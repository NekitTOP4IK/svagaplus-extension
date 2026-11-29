import browser from '../../shared/browser';
import { readDevOverrides } from '../../devtools/seam';
import { isRedirectRequest } from './redirect';
import { createRedirectManager, type RedirectApi, type RedirectManager } from './redirect-manager';

type DnrNamespace = Pick<RedirectApi, 'getSessionRules' | 'updateSessionRules'> & {
  isRegexSupported(options: { regex: string }): Promise<{ isSupported: boolean }>;
};

let manager: RedirectManager | null | undefined;

function getManager(): RedirectManager | null {
  if (manager !== undefined) return manager;
  const dnr = (browser as unknown as { declarativeNetRequest?: Partial<DnrNamespace> }).declarativeNetRequest;
  if (!dnr?.getSessionRules || !dnr.updateSessionRules) {
    manager = null;
    return manager;
  }
  manager = createRedirectManager({
    getSessionRules: () => dnr.getSessionRules!(),
    updateSessionRules: (update) => dnr.updateSessionRules!(update),
    hasOrigins: (origins) => browser.permissions.contains({ origins }),
    isRegexSupported: dnr.isRegexSupported
      ? (regex) => dnr.isRegexSupported!({ regex }).then((result) => result.isSupported)
      : undefined,
  });
  return manager;
}

export function handleVodUnmuteMessage(
  type: string,
  message: object,
  sender: browser.Runtime.MessageSender,
): Promise<unknown> | undefined {
  if (type !== 'vodUnmute:redirect' && type !== 'vodUnmute:clear') return undefined;
  const tabId = sender.tab?.id;
  const current = getManager();
  if (tabId === undefined) return Promise.resolve({ ok: false, reason: 'no tab' });
  if (!current) return Promise.resolve({ ok: false, reason: 'no declarativeNetRequest' });
  if (type === 'vodUnmute:clear') return current.clear(tabId).then(() => ({ ok: true }));
  const request = (message as { request?: unknown }).request;
  if (!isRedirectRequest(request)) return Promise.resolve({ ok: false, reason: 'bad request' });
  return readDevOverrides().then((overrides) =>
    overrides.vodOverlayOnly
      ? current.clear(tabId).then(() => ({ ok: false, reason: 'overlay only' }))
      : current.install(tabId, request),
  );
}

export function startVodUnmuteBackground(): void {
  browser.tabs.onRemoved?.addListener((tabId) => {
    void getManager()?.clear(tabId);
  });
}
