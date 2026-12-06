import { info } from './log';
import { parseVodIdFromUrl } from './model';
import { createRangePlayer } from './player';
import { renderMutedNotice } from './notice';
import { renderServerOffer } from './offer';
import { renderSeekbarRanges } from './seekbar';
import { startVodSession, type SessionDeps } from './session';
import type { ServerAudio, ServerChannel } from './server-source';
import { fetchAudioPlaylist, fetchMuteInfo, probeSegment, segmentsExist } from './twitch-api';
import type { RedirectRequest } from './redirect';

type Session = { dispose(): void };
export type RedirectChannel = {
  install: (request: RedirectRequest) => Promise<boolean>;
  clear: () => void;
};
export type ServerSource = {
  settings(): { enabled: boolean; offered: boolean };
  channels(): Promise<{ channels: ServerChannel[]; signedIn: boolean } | null>;
  recording(vodId: string): Promise<ServerAudio | null>;
  answerOffer(action: 'enable' | 'dismiss'): void;
};
type StartOptions = { startSession?: (vodId: string) => Session; redirect?: RedirectChannel; server?: ServerSource };

const NO_REDIRECT: RedirectChannel = { install: async () => false, clear: () => undefined };

const URL_POLL_MS = 1000;

let watching = false;
let historyPatched = false;
let startSession: (vodId: string) => Session = defaultStartSession;
let redirect: RedirectChannel = NO_REDIRECT;
let server: ServerSource | null = null;
let currentVodId: string | null = null;
let currentSession: Session | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

function findVideo(): HTMLVideoElement | null {
  return document.querySelector<HTMLVideoElement>('[data-a-target="video-player"] video') ?? document.querySelector('video');
}

function defaultStartSession(vodId: string): Session {
  const deps: SessionDeps = {
    fetchMuteInfo,
    fetchAudioPlaylist,
    probeSegment,
    segmentsExist,
    installRedirect: (request) => redirect.install(request),
    clearRedirect: () => redirect.clear(),
    createPlayer: createRangePlayer,
    renderSeekbar: renderSeekbarRanges,
    renderNotice: renderMutedNotice,
    findVideo,
    setInterval: (handler, ms) => setInterval(handler, ms),
    clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
    document,
    currentVodId: () => parseVodIdFromUrl(location.href),
    serverAudio: server ? server.settings() : { enabled: false, offered: true },
    serverChannels: async () => (server ? server.channels() : null),
    serverRecording: async (id) => (server ? server.recording(id) : null),
    renderOffer: renderServerOffer,
    answerOffer: (action) => server?.answerOffer(action),
  };
  return startVodSession(vodId, deps);
}

function sync(): void {
  if (!watching) return;
  const vodId = parseVodIdFromUrl(location.href);
  if (vodId === currentVodId) return;
  currentSession?.dispose();
  currentSession = null;
  currentVodId = vodId;
  if (vodId) {
    info('session start', vodId);
    currentSession = startSession(vodId);
  }
}

// Twitch меняет адрес из основного мира страницы, а патч history из content script
// видит не все переходы, поэтому адрес ещё и опрашивается.
function patchHistory(): void {
  if (historyPatched) return;
  historyPatched = true;
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method].bind(history);
    history[method] = (...args: Parameters<History['pushState']>) => {
      original(...args);
      sync();
    };
  }
  window.addEventListener('popstate', sync);
}

export function startVodUnmuteContent(options: StartOptions = {}): void {
  if (watching) return;
  watching = true;
  startSession = options.startSession ?? defaultStartSession;
  redirect = options.redirect ?? NO_REDIRECT;
  server = options.server ?? null;
  patchHistory();
  pollTimer = setInterval(sync, URL_POLL_MS);
  sync();
}

export function restartVodSession(): void {
  currentVodId = null;
  sync();
}

export function stopVodUnmuteContent(): void {
  watching = false;
  if (pollTimer !== null) clearInterval(pollTimer);
  pollTimer = null;
  currentSession?.dispose();
  currentSession = null;
  currentVodId = null;
}
