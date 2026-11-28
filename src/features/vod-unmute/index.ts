import { info } from './log';
import { parseVodIdFromUrl } from './model';
import { createRangePlayer } from './player';
import { renderSeekbarRanges } from './seekbar';
import { startVodSession, type SessionDeps } from './session';
import { fetchAudioPlaylist, fetchMuteInfo, isReachable } from './twitch-api';

type Session = { dispose(): void };
type StartOptions = { startSession?: (vodId: string) => Session };

const URL_POLL_MS = 1000;

let watching = false;
let historyPatched = false;
let startSession: (vodId: string) => Session = defaultStartSession;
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
    isReachable,
    createPlayer: createRangePlayer,
    renderSeekbar: renderSeekbarRanges,
    findVideo,
    setInterval: (handler, ms) => setInterval(handler, ms),
    clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    now: () => Date.now(),
    document,
    currentVodId: () => parseVodIdFromUrl(location.href),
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
  patchHistory();
  pollTimer = setInterval(sync, URL_POLL_MS);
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
