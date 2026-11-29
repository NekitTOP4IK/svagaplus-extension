import { buildRedirectRules, NUMBERS_PER_RULE_STEPS, type RedirectRequest, type RedirectRule } from './redirect';

type StoredRule = { id: number; condition?: { tabIds?: number[] } };

export type RedirectApi = {
  getSessionRules(): Promise<StoredRule[]>;
  updateSessionRules(update: { removeRuleIds?: number[]; addRules?: RedirectRule[] }): Promise<void>;
  hasOrigins(origins: string[]): Promise<boolean>;
  isRegexSupported?(regex: string): Promise<boolean>;
};

export type InstallResult = { ok: true } | { ok: false; reason: string };

export type RedirectManager = {
  install(tabId: number, request: RedirectRequest): Promise<InstallResult>;
  clear(tabId: number): Promise<void>;
};

export function createRedirectManager(api: RedirectApi): RedirectManager {
  let queue: Promise<unknown> = Promise.resolve();

  // Номера правил выдаются по текущему списку, поэтому параллельные вызовы раздали бы одинаковые id.
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  }

  async function fittingRules(request: RedirectRequest, tabId: number, firstId: number): Promise<RedirectRule[] | null> {
    const check = api.isRegexSupported;
    if (!check) return buildRedirectRules(request, tabId, firstId, 1);
    for (const perRule of NUMBERS_PER_RULE_STEPS) {
      const rules = buildRedirectRules(request, tabId, firstId, perRule);
      const supported = await Promise.all(rules.map((rule) => check(rule.condition.regexFilter)));
      if (supported.every(Boolean)) return rules;
    }
    return null;
  }

  async function tabRuleIds(tabId: number): Promise<{ own: number[]; maxId: number }> {
    const rules = await api.getSessionRules();
    return {
      own: rules.filter((rule) => rule.condition?.tabIds?.includes(tabId)).map((rule) => rule.id),
      maxId: rules.reduce((max, rule) => Math.max(max, rule.id), 0),
    };
  }

  return {
    install(tabId, request) {
      return serial(async () => {
        try {
          const { own, maxId } = await tabRuleIds(tabId);
          // Иначе правила прошлой страницы этой вкладки подменят сегменты, а оверлей сыграет поверх них.
          const refuse = async (reason: string): Promise<InstallResult> => {
            if (own.length) await api.updateSessionRules({ removeRuleIds: own });
            return { ok: false, reason };
          };
          if (!(await api.hasOrigins([`https://${request.host}/*`, 'https://www.twitch.tv/*']))) {
            return refuse(`no host permission for ${request.host}`);
          }
          const rules = await fittingRules(request, tabId, maxId + 1);
          if (!rules) return refuse('regex too complex');
          await api.updateSessionRules({ removeRuleIds: own, addRules: rules });
          return { ok: true };
        } catch (error) {
          return { ok: false, reason: String(error) };
        }
      });
    },
    clear(tabId) {
      return serial(async () => {
        try {
          const { own } = await tabRuleIds(tabId);
          if (own.length) await api.updateSessionRules({ removeRuleIds: own });
        } catch {
          /* правила сессии всё равно исчезнут с закрытием браузера */
        }
      });
    },
  };
}
