import browser from '../../shared/browser';
import type { RoomInfo } from '../content';
import { COLORS } from './colors';
import { button, info, row, section, setInfo, toggle, toolCard } from './controls';
import type { DevtoolsShell } from './shell';
import { activeTwitchTab, askTab } from './tab';

const POLL_MS = 1000;
const NO_TAB = 'Откройте вкладку Twitch';

export type RoomLines = (tabId: number, room: RoomInfo) => Promise<string[]>;

function seconds(at: number | null): string {
  return at === null ? '—' : `${Math.max(0, Math.ceil((at - Date.now()) / 1000))} с`;
}

export function roomLines(room: RoomInfo): string[] {
  return [
    `канал: ${room.channel ?? '—'}`,
    `сокет: ${room.connected ? 'подключён' : 'нет связи'}${room.offline ? ' (сервер недоступен)' : ''}`,
    `неудачных попыток: ${room.failedAttempts}, повтор через ${seconds(room.nextRetryAt)}`,
    `переподключений: ${room.reconnects}`,
    room.joinAck
      ? `join ack: rev ${room.joinAck.rev}, global_rev ${room.joinAck.global_rev}${room.joinAck.reconnect ? ', после реконнекта' : ''}`
      : 'join ack: ещё не было',
  ];
}

export function webSection(shell: DevtoolsShell, extraLines?: RoomLines): HTMLElement {
  const color = COLORS.web;
  const roomInfo = info([NO_TAB]);
  let tabId: number | null = null;

  const drop = button('Разорвать соединение', () => {
    if (tabId !== null) void askTab(tabId, { type: 'devtools:drop' }).then(poll);
  });
  const offline = toggle(false, (on) => {
    if (tabId !== null) void askTab(tabId, { type: 'devtools:setOffline', on }).then(() => {
      shell.refreshOverrides();
      return poll();
    });
  });
  const reconnect = button('Переподключить', () => {
    if (tabId !== null) void askTab(tabId, { type: 'devtools:reconnect' }).then(() => {
      shell.refreshOverrides();
      return poll();
    });
  });
  const openLog = button('Открыть лог', () => {
    if (tabId === null) return;
    void browser.tabs.create({ url: `${browser.runtime.getURL('src/devtools/log/log.html')}?tab=${tabId}` });
  });
  const controls = [drop, offline, reconnect, openLog];

  async function poll(): Promise<void> {
    tabId = await activeTwitchTab().catch(() => null);
    const room = tabId === null ? null : await askTab<RoomInfo>(tabId, { type: 'devtools:room' });
    for (const control of controls) control.disabled = room === null;
    if (!room || tabId === null) {
      setInfo(roomInfo, [NO_TAB]);
      return;
    }
    offline.setAttribute('aria-checked', String(room.offline));
    const extra = extraLines ? await extraLines(tabId, room).catch(() => []) : [];
    setInfo(roomInfo, [...roomLines(room), ...extra]);
  }

  let timer: number | null = null;
  shell.onOpenChange((open) => {
    if (timer !== null) window.clearInterval(timer);
    timer = open ? window.setInterval(() => void poll(), POLL_MS) : null;
    if (open) void poll();
  });

  return section('Веб', color, [
    toolCard({ title: 'Комната', color, stacked: true, control: roomInfo }),
    toolCard({
      title: 'Разорвать соединение',
      hint: 'Настоящий обрыв: дальше обычный реконнект и вход в комнату',
      color,
      control: drop,
    }),
    toolCard({
      title: 'Сервер недоступен',
      hint: 'Пока включено, переподключения проваливаются',
      color,
      control: offline,
    }),
    toolCard({
      title: 'Переподключить сейчас',
      hint: 'Снимает «сервер недоступен» и не ждёт бэкоффа. После плашки потери покажет «восстановлено»',
      color,
      control: reconnect,
    }),
    toolCard({ title: 'Лог сокета', hint: 'Входящие события в отдельной вкладке', color, control: row(openLog) }),
  ]);
}
