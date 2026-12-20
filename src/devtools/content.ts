import browser from '../shared/browser';
import { useSocketDevHooks, type IoSocket, type SharedSocket } from '../shared/socket';
import { getCurrentChannelLogin } from '../shared/twitch';
import { RingLog } from './ring-log';

export interface JoinAckInfo {
  rev: number;
  global_rev: number;
  reconnect: boolean;
  at: number;
}

export interface RoomInfo {
  channel: string | null;
  connected: boolean;
  failedAttempts: number;
  nextRetryAt: number | null;
  reconnects: number;
  joinAck: JoinAckInfo | null;
  offline: boolean;
}

export interface ContentDevDeps {
  refreshCurrentChannel(): void;
  inspectViewer(login: string): unknown;
}

type RawSocket = IoSocket & {
  onAny?: (listener: (event: string, ...args: unknown[]) => void) => unknown;
  io?: { on?: (event: string, handler: (...args: unknown[]) => void) => unknown; engine?: { close?: () => void } };
};

const log = new RingLog();
let raw: RawSocket | null = null;
let shared: SharedSocket | null = null;
let offline = false;
let connects = 0;
let wasConnected = false;
let channel: string | null = null;
let joinAck: JoinAckInfo | null = null;

function tap(socket: IoSocket, wrapped: SharedSocket): void {
  raw = socket as RawSocket;
  shared = wrapped;
  if (typeof raw.onAny === 'function') raw.onAny((event, ...args) => log.push('in', event, args));
  if (typeof raw.io?.on === 'function') {
    raw.io.on('close', (reason) => log.push('lifecycle', 'close', [reason]));
    raw.io.on('error', (error) => log.push('lifecycle', 'error', [error instanceof Error ? error.message : String(error)]));
  }
  wrapped.onState((state) => {
    if (state.connected && !wasConnected) {
      connects += 1;
      log.push('lifecycle', 'connect', []);
    } else if (!state.connected && state.failedAttempts > 0) {
      log.push('lifecycle', 'retry', [{ failedAttempts: state.failedAttempts, nextRetryAt: state.nextRetryAt }]);
    }
    wasConnected = state.connected;
  });
}

/** Обычный disconnect() socket.io считает ручным и не переподключается; закрытие транспорта даёт настоящий обрыв. */
function drop(): boolean {
  const close = raw?.io?.engine?.close;
  if (typeof close !== 'function') return false;
  close.call(raw?.io?.engine);
  return true;
}

/** Не ждёт таймера бэкоффа: снимает «сервер недоступен» и подключается сразу. */
function reconnect(): boolean {
  offline = false;
  if (!raw || shared?.state().connected) return false;
  raw.connect();
  return true;
}

export function noteJoinAck(channelName: string, ack: unknown, reconnect: boolean): void {
  channel = channelName;
  if (!ack || typeof ack !== 'object') return;
  const { rev, global_rev } = ack as { rev?: unknown; global_rev?: unknown };
  if (typeof rev !== 'number' || typeof global_rev !== 'number') return;
  joinAck = { rev, global_rev, reconnect, at: Date.now() };
}

function room(): RoomInfo {
  const state = shared?.state() ?? { connected: false, failedAttempts: 0, nextRetryAt: null };
  return {
    channel: channel ?? getCurrentChannelLogin(),
    connected: state.connected,
    failedAttempts: state.failedAttempts,
    nextRetryAt: state.nextRetryAt,
    reconnects: Math.max(0, connects - 1),
    joinAck,
    offline,
  };
}

function answer(message: { type: string; since?: unknown; on?: unknown; login?: unknown }, deps: ContentDevDeps): unknown {
  switch (message.type) {
    case 'devtools:resetTab':
      deps.refreshCurrentChannel();
      return { ok: true };
    case 'devtools:inspectTab':
      return typeof message.login === 'string' ? deps.inspectViewer(message.login) : null;
    case 'devtools:room':
      return room();
    case 'devtools:drop':
      return { ok: drop() };
    case 'devtools:reconnect':
      return { ok: reconnect() };
    case 'devtools:setOffline':
      offline = message.on === true;
      if (offline) drop();
      return { ok: true };
    case 'devtools:log':
      return log.since(typeof message.since === 'number' ? message.since : 0);
    case 'devtools:clearLog':
      log.clear();
      return { ok: true };
    default:
      return undefined;
  }
}

export function startDevtoolsContent(deps: ContentDevDeps): void {
  useSocketDevHooks({ tap, blocked: () => offline });
  browser.runtime.onMessage.addListener((message: unknown) => {
    if (!message || typeof message !== 'object') return undefined;
    const type = (message as { type?: unknown }).type;
    if (typeof type !== 'string' || !type.startsWith('devtools:')) return undefined;
    const reply = answer(message as { type: string }, deps);
    return reply === undefined ? undefined : Promise.resolve(reply);
  });
}
