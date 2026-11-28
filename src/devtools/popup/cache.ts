import browser from '../../shared/browser';
import type { CacheKind, InspectAnswer } from '../background';
import type { RoomInfo } from '../content';
import { COLORS } from './colors';
import { button, info, inputWithButton, row, section, setInfo, toolCard } from './controls';
import type { RoomLines } from './web';
import { activeTwitchTab, askTab, twitchTabs } from './tab';

interface SnapshotInfo {
  mode: string | null;
  rev: number;
  globalRev: number;
  etag: string | null;
  viewers: number;
}

const KINDS: Array<[CacheKind[], string]> = [
  [['badges'], 'Бейджи'],
  [['snapshots'], 'Snapshot'],
  [['ratings'], 'Рейтинг'],
  [['cooldowns'], 'Cooldown'],
];
const ALL: CacheKind[] = ['badges', 'snapshots', 'ratings', 'cooldowns'];

function json(value: unknown): string {
  return value === null || value === undefined ? '—' : JSON.stringify(value, null, 2);
}

export const snapshotLines: RoomLines = async (_tabId, room: RoomInfo) => {
  if (!room.channel) return [];
  const snapshot = await browser.runtime.sendMessage({ type: 'devtools:snapshotInfo', channel: room.channel }) as SnapshotInfo | null;
  if (!snapshot) return ['snapshot: не загружен'];
  return [`snapshot: ${snapshot.mode ?? 'загружается'}, rev ${snapshot.rev}, global_rev ${snapshot.globalRev}, зрителей ${snapshot.viewers}`, `etag: ${snapshot.etag ?? '—'}`];
};

async function clear(kinds: CacheKind[]): Promise<string> {
  await browser.runtime.sendMessage({ type: 'devtools:clearCache', kinds });
  const tabs = await twitchTabs().catch(() => []);
  await Promise.all(tabs.map((tabId) => askTab(tabId, { type: 'devtools:resetTab' })));
  return `Сброшено: ${kinds.join(', ')}; вкладок Twitch перерисовано: ${tabs.length}`;
}

export function cacheSection(): HTMLElement {
  const color = COLORS.cache;
  const status = document.createElement('div');
  status.className = 'svp-dt-note';
  const run = (kinds: CacheKind[]): void => {
    status.textContent = 'Сбрасываю…';
    clear(kinds)
      .then((text) => {
        status.textContent = text;
      })
      .catch(() => {
        status.textContent = 'Не удалось сбросить';
      });
  };
  const buttons = row(...KINDS.map(([kinds, label]) => button(label, () => run(kinds))), button('Сбросить всё', () => run(ALL)));

  const result = info(['Введите логин зрителя']);
  const inspect = inputWithButton({
    placeholder: 'логин',
    value: '',
    button: 'Показать',
    onSubmit: (login) => {
      void (async () => {
        if (!login) return;
        const tabId = await activeTwitchTab().catch(() => null);
        const room = tabId === null ? null : await askTab<RoomInfo>(tabId, { type: 'devtools:room' });
        if (tabId === null || !room?.channel) {
          setInfo(result, ['Откройте вкладку Twitch']);
          return;
        }
        const [background, tab] = await Promise.all([
          browser.runtime.sendMessage({ type: 'devtools:inspect', channel: room.channel, login }) as Promise<InspectAnswer | { ok: false }>,
          askTab<{ style: unknown; cached: unknown }>(tabId, { type: 'devtools:inspectTab', login }),
        ]);
        if (!background || 'ok' in background) {
          setInfo(result, ['Это не похоже на логин Twitch']);
          return;
        }
        setInfo(result, [
          `канал: ${room.channel}`,
          `бейджи (источник: ${background.source}):`,
          json(background.viewer),
          background.badges ? json(background.badges) : '',
          'стиль ника во вкладке:',
          json(tab?.style),
          `алиас: ${background.alias ?? '—'}`,
          'рейтинг в кэше фона:',
          json(background.rating),
          `cooldown: ${background.cooldowns.length ? background.cooldowns.join(', ') : 'нет'}`,
        ].filter((line) => line !== ''));
      })();
    },
  });

  return section('Кэш', color, [
    toolCard({ title: 'Сброс кэша', hint: 'Фон и открытые вкладки Twitch', color, stacked: true, control: row(buttons, status) }),
    toolCard({
      title: 'Инспектор пользователя',
      hint: 'Что расширение знает о зрителе на текущем канале',
      color,
      stacked: true,
      control: row(inspect, result),
    }),
  ]);
}
