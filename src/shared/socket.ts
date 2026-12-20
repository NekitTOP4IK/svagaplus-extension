import { BACKEND_URL } from './config';

declare const io: undefined | IoFactory;

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 15000;
const JITTER = 0.7;
const MANUAL_DISCONNECT = 'io client disconnect';
const LOG_PREFIX = '[Svaga+ socket]';

export interface IoSocket {
  on(event: string, handler: (...args: any[]) => void): unknown;
  off(event: string, handler: (...args: any[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  connect(): unknown;
}

export type IoFactory = (url: string, options: Record<string, unknown>) => IoSocket;

export interface ConnectionState {
  connected: boolean;
  failedAttempts: number;
  nextRetryAt: number | null;
}

export interface SharedSocket {
  emit(event: string, data?: unknown, ack?: (response?: unknown) => void): void;
  on(event: string, handler: (msg: any) => void): () => void;
  onConnect(handler: () => void): () => void;
  onState(listener: (s: ConnectionState) => void): () => void;
  state(): ConnectionState;
}

/** Точка для staging-инструментов: лог событий, настоящий разрыв и «сервер недоступен». */
export interface SocketDevHooks {
  tap(raw: IoSocket, shared: SharedSocket): void;
  blocked(): boolean;
}

export interface SharedSocketDeps {
  io: IoFactory;
  url: string;
  now: () => number;
  random: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
  hooks?: SocketDevHooks;
}

export function reconnectDelay(attempt: number, random: number): number {
  const base = Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS);
  return Math.round(base * (1 + JITTER * (2 * random - 1)));
}

export function createSharedSocket(deps: SharedSocketDeps): SharedSocket {
  const socket = deps.io(deps.url, { transports: ['websocket'], reconnection: false });

  let state: ConnectionState = { connected: false, failedAttempts: 0, nextRetryAt: null };
  let retryTimer: unknown = null;
  const connectHandlers = new Set<() => void>();
  const stateListeners = new Set<(s: ConnectionState) => void>();

  const snapshot = (): ConnectionState => ({ ...state });

  const safely = (fn: () => void): void => {
    try {
      fn();
    } catch (error) {
      console.warn(LOG_PREFIX, 'listener threw', error);
    }
  };

  const setState = (next: ConnectionState): void => {
    state = next;
    for (const listener of [...stateListeners]) safely(() => listener(snapshot()));
  };

  const clearRetry = (): void => {
    if (retryTimer === null) return;
    deps.clearTimer(retryTimer);
    retryTimer = null;
  };

  const registerFailure = (): void => {
    clearRetry();
    const failedAttempts = state.failedAttempts + 1;
    const delay = reconnectDelay(failedAttempts, deps.random());
    retryTimer = deps.setTimer(() => {
      retryTimer = null;
      if (deps.hooks?.blocked()) {
        registerFailure();
        return;
      }
      socket.connect();
      setState({ ...state, nextRetryAt: null });
    }, delay);
    setState({ connected: false, failedAttempts, nextRetryAt: deps.now() + delay });
  };

  socket.on('connect', () => {
    clearRetry();
    setState({ connected: true, failedAttempts: 0, nextRetryAt: null });
    for (const handler of [...connectHandlers]) safely(handler);
  });

  socket.on('connect_error', (error: unknown) => {
    console.warn(LOG_PREFIX, 'connect_error', error instanceof Error ? error.message : String(error));
    registerFailure();
  });

  socket.on('disconnect', (reason: string) => {
    if (reason === MANUAL_DISCONNECT) {
      clearRetry();
      setState({ connected: false, failedAttempts: state.failedAttempts, nextRetryAt: null });
      return;
    }
    registerFailure();
  });

  const shared: SharedSocket = {
    emit(event, data, ack) {
      if (!state.connected) return;
      // socket.io sends a trailing undefined as null, and Flask-SocketIO then
      // passes it to handlers that take no arguments.
      const args: unknown[] = data === undefined ? [] : [data];
      if (ack) args.push(ack);
      socket.emit(event, ...args);
    },
    on(event, handler) {
      socket.on(event, handler);
      return () => {
        socket.off(event, handler);
      };
    },
    onConnect(handler) {
      connectHandlers.add(handler);
      if (state.connected) safely(handler);
      return () => {
        connectHandlers.delete(handler);
      };
    },
    onState(listener) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    state: snapshot,
  };
  deps.hooks?.tap(socket, shared);
  return shared;
}

let shared: SharedSocket | null = null;
let devHooks: SocketDevHooks | undefined;

/** Регистрируется до первого getSharedSocket; prod-сборка её не вызывает. */
export function useSocketDevHooks(hooks: SocketDevHooks): void {
  devHooks = hooks;
}

export function getSharedSocket(): SharedSocket | null {
  if (shared) return shared;
  if (typeof io === 'undefined') return null;
  shared = createSharedSocket({
    hooks: devHooks,
    io,
    url: BACKEND_URL,
    now: () => Date.now(),
    random: () => Math.random(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  });
  return shared;
}
