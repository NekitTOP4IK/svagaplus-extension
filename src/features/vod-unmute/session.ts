import { info, warn } from './log';
import { buildCdnRanges, type AudioPlaylist, type MuteInfo, type RestoreRange } from './model';
import { mutedNoticeText, type renderMutedNotice } from './notice';
import type { renderServerOffer } from './offer';
import type { RangePlayer } from './player';
import { parseCdnLocation, rangeMayBeBuffered, restoredNumber, segmentCheckUrls, type RedirectRequest } from './redirect';
import type { renderSeekbarRanges } from './seekbar';
import { buildServerRanges, segmentNumber, withKey, type ServerAudio, type ServerChannel } from './server-source';
import { AUDIBLE_EARLY_SEC, decideSync, INITIAL_SYNC_STATE, type SyncState } from './sync';

export const PRELOAD_SEC = 20;
export const TICK_MS = 250;
const MAX_START_SHIFT_SEC = 1;
const KEY_REFRESH_LEAD_SEC = 60;
// Пол защищает от цикла запросов, если часы зрителя ушли вперёд сервера; потолок — предел setTimeout.
const MIN_KEY_REFRESH_MS = 60_000;
const KEY_RETRY_MS = 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const WARMUP_VOLUME = 0.0001;

const SETTLE_TIMEOUT_MS = 15_000;
const LENGTH_TOLERANCE_SEC = 2;

const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
const VIDEO_EVENTS = ['pause', 'play', 'playing', 'seeking', 'seeked', 'ratechange', 'waiting', 'volumechange'];

export type SessionDeps = {
  fetchMuteInfo: (vodId: string) => Promise<MuteInfo | null>;
  fetchAudioPlaylist: (vodId: string) => Promise<AudioPlaylist | null>;
  probeSegment: (initUrl: string, url: string) => Promise<{ time: number | null } | null>;
  segmentsExist: (urls: string[]) => Promise<boolean>;
  installRedirect: (request: RedirectRequest) => Promise<boolean>;
  clearRedirect: () => void;
  createPlayer: () => RangePlayer;
  renderSeekbar: typeof renderSeekbarRanges;
  renderNotice: typeof renderMutedNotice;
  findVideo: () => HTMLVideoElement | null;
  setInterval: (handler: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
  setTimeout: (handler: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  now: () => number;
  document: Document;
  currentVodId: () => string | null;
  serverAudio: { enabled: boolean; offered: boolean };
  serverChannels: () => Promise<{ channels: ServerChannel[]; signedIn: boolean } | null>;
  serverRecording: (vodId: string) => Promise<ServerAudio | null>;
  renderOffer: typeof renderServerOffer;
  answerOffer: (action: OfferAnswer) => void;
};

export type OfferAnswer = 'shown' | 'enable' | 'dismiss';
export type SessionOptions = { redirected?: readonly string[] };
export type VodSession = {
  ready: Promise<void>;
  dispose(options?: { keepRedirect?: boolean }): void;
  redirected(): string[];
  dismissOffer(): void;
};

const firstRestored = (range: RestoreRange): string => range.segments[range.leadIn ? 1 : 0].url;
const restoredNumbers = (range: RestoreRange): string[] =>
  range.segments.slice(range.leadIn ? 1 : 0).flatMap(({ url }) => restoredNumber(url) ?? []);

function numberOfUrl(url: string): number | null {
  return segmentNumber(url.slice(url.lastIndexOf('/') + 1).split('?')[0]);
}

// Плеер Twitch ставит звук по меткам времени сегментов, а они отстают от позиций в плейлисте на десятки мс.
function withProbedStarts(
  candidates: RestoreRange[],
  probes: ({ time: number | null } | null)[],
  timeBase: number | null,
): RestoreRange[] {
  return candidates.flatMap((range, index) => {
    const probe = probes[index];
    if (!probe) return [];
    const start = timeBase !== null && probe.time !== null ? probe.time - timeBase : null;
    return start !== null && Math.abs(start - range.start) < MAX_START_SHIFT_SEC ? [{ ...range, start, timeBase }] : [range];
  });
}

export function startVodSession(vodId: string, deps: SessionDeps, options: SessionOptions = {}): VodSession {
  let disposed = false;
  let timer: unknown = null;
  let player: RangePlayer | null = null;
  let overlay: ReturnType<typeof renderSeekbarRanges> | null = null;
  let notice: ReturnType<typeof renderMutedNotice> | null = null;
  let mutedTotal = 0;
  let boundaryTimer: unknown = null;
  let boundVideo: HTMLVideoElement | null = null;
  let ranges: RestoreRange[] = [];
  let shown: RestoreRange[] = [];
  // Номера, на которые у вкладки, возможно, стоят правила: прошлая сессия той же записи их не сняла.
  const carried = new Set(options.redirected ?? []);
  let redirectedNumbers = [...carried];
  let redirectRequested = carried.size > 0;
  let sync: SyncState = INITIAL_SYNC_STATE;
  let serverRanges: RestoreRange[] = [];
  let keyTimer: unknown = null;
  let offer: { dispose(): void } | null = null;
  let offerClosed = false;
  let audibleIndex: number | null = null;

  const usable = (index: number): boolean => !sync.disabled.includes(index);

  function refreshSeekbar(): void {
    const left = shown.filter((range) => !ranges.includes(range) || usable(ranges.indexOf(range)));
    overlay?.update(left.map(({ start, end, source }) => ({ start, end, source })));
    if (left.length) notice?.update(noticeText(left));
    else {
      notice?.dispose();
      notice = null;
    }
  }

  function noticeText(visible: RestoreRange[]): string {
    return mutedNoticeText(visible.length, mutedTotal, visible.some((range) => range.source === 'server'));
  }

  function cancelBoundary(): void {
    if (boundaryTimer !== null) deps.clearTimeout(boundaryTimer);
    boundaryTimer = null;
  }

  function scheduleBoundary(delayMs: number): void {
    cancelBoundary();
    boundaryTimer = deps.setTimeout(() => {
      boundaryTimer = null;
      tick();
    }, Math.max(0, Math.round(delayMs)));
  }

  function drop(range: RestoreRange): void {
    const index = ranges.indexOf(range);
    if (index < 0 || !usable(index)) return;
    sync = { ...sync, disabled: [...sync.disabled, index] };
    refreshSeekbar();
  }

  function bind(video: HTMLVideoElement | null): void {
    if (video === boundVideo) return;
    VIDEO_EVENTS.forEach((name) => boundVideo?.removeEventListener(name, tick));
    boundVideo = video;
    VIDEO_EVENTS.forEach((name) => boundVideo?.addEventListener(name, tick));
  }

  function targetRange(time: number): RestoreRange | null {
    const active = ranges.find((range, index) => usable(index) && range.start <= time && time < range.end);
    if (active) return active;
    return ranges.find((range, index) => usable(index) && range.start > time && range.start - time <= PRELOAD_SEC) ?? null;
  }

  function tick(): void {
    if (disposed || !player) return;
    const video = deps.findVideo();
    bind(video);
    if (!video) return;
    const current = player;
    const element = current.element;
    if (deps.currentVodId() !== vodId) {
      if (!element.paused) element.pause();
      return;
    }
    const time = video.currentTime;

    const target = targetRange(time);
    if (target) {
      void current.load(target, Math.max(time, target.playFrom)).then((ok) => {
        if (ok === false && !disposed) drop(target);
      });
    }

    const before = sync.disabled.length;
    const { action, state } = decideSync(
      {
        currentTime: time,
        paused: video.paused,
        waiting: video.readyState < HAVE_FUTURE_DATA,
        playbackRate: video.playbackRate,
        volume: video.volume,
        muted: video.muted,
      },
      { currentTime: element.currentTime, ready: element.readyState >= HAVE_FUTURE_DATA },
      ranges,
      sync,
      deps.now(),
    );
    sync = state;
    const nowAudible = action.audible ? action.activeRange : null;
    if (nowAudible !== audibleIndex) {
      audibleIndex = nowAudible;
      if (nowAudible !== null) {
        info('boundary', nowAudible, {
          video: time.toFixed(3),
          audio: element.currentTime.toFixed(3),
          ready: element.readyState,
          paused: element.paused,
          loaded: current.loaded === ranges[nowAudible],
        });
      }
    }
    if (action.seekTo !== null && action.activeRange !== null) {
      info('resync', action.activeRange, { video: time.toFixed(3), audio: element.currentTime.toFixed(3), audible: action.audible });
    }
    if (sync.disabled.length !== before) refreshSeekbar();

    element.muted = false;
    element.volume = action.audible && !action.muted ? Math.max(action.volume, WARMUP_VOLUME) : WARMUP_VOLUME;
    const index = action.activeRange;
    if (index === null || current.loaded !== ranges[index]) {
      cancelBoundary();
      if (!element.paused) {
        if (audibleIndex !== null) info('overlay pause', index === null ? 'no range' : 'not loaded', time.toFixed(3));
        element.pause();
      }
      return;
    }
    const untilStartMs = ((ranges[index].start - AUDIBLE_EARLY_SEC - time) / action.playbackRate) * 1000;
    if (!action.audible && action.play && untilStartMs <= TICK_MS) scheduleBoundary(untilStartMs);
    element.playbackRate = action.playbackRate;
    if (action.seekTo !== null) element.currentTime = action.seekTo;
    if (action.play && element.paused) {
      element.play().catch((error: unknown) => warn('play rejected', error));
    } else if (!action.play && !element.paused) {
      info('overlay pause', video.paused ? 'video paused' : 'video waiting', time.toFixed(3), 'video ready', video.readyState);
      element.pause();
    }
  }

  async function prepare(): Promise<void> {
    const mute = await deps.fetchMuteInfo(vodId);
    if (disposed) return;
    if (!mute) {
      warn('no mute info', vodId);
      return;
    }
    info('VOD', vodId, 'muted ranges', mute.ranges.length);
    if (!mute.ranges.length) return;
    const playlist = await deps.fetchAudioPlaylist(vodId);
    if (disposed || !playlist) return;
    const candidates = buildCdnRanges(playlist, mute.ranges);
    const [base, ...probes] = await Promise.all([
      playlist.initUri ? deps.probeSegment(playlist.baseUrl + playlist.initUri, playlist.baseUrl + playlist.segments[0].name) : null,
      ...candidates.map((range) => deps.probeSegment(range.initUrl, firstRestored(range))),
    ]);
    if (disposed) return;
    const timeBase = base?.time ?? null;
    if (playlist.initUri && timeBase === null) warn('no time base, using playlist times', vodId);
    if (!playlist.initUri) info('TS playlist', vodId);
    const cdn = withProbedStarts(candidates, probes, timeBase);
    const covered = new Set(cdn.flatMap((range) => range.segments.slice(range.leadIn ? 1 : 0).flatMap(({ url }) => numberOfUrl(url) ?? [])));
    const [redirected, server] = await Promise.all([
      redirectRanges(playlist, cdn, mute.lengthSeconds),
      serverSource(mute, playlist, covered, timeBase).catch((error: unknown) => {
        warn('server source failed', error);
        return [] as RestoreRange[];
      }),
    ]);
    if (disposed) return;
    shown = [...cdn, ...server].sort((a, b) => a.start - b.start);
    ranges = shown.filter((range) => !redirected.includes(range));
    info('restorable ranges', shown.length, 'cdn', cdn.length, 'of', candidates.length, 'redirected', redirected.length, 'server', server.length);
    if (!shown.length) return;
    overlay = deps.renderSeekbar(deps.document, mute.lengthSeconds, shown.map(({ start, end, source }) => ({ start, end, source })));
    mutedTotal = mute.ranges.length;
    notice = deps.renderNotice(deps.document, noticeText(shown));
    if (!ranges.length) return;
    player = deps.createPlayer();
    const element = player.element;
    ['waiting', 'stalled', 'playing'].forEach((name) =>
      element.addEventListener?.(name, () => {
        if (audibleIndex !== null) info('overlay', name, element.currentTime.toFixed(3), 'ready', element.readyState);
      }),
    );
    timer = deps.setInterval(tick, TICK_MS);
  }

  async function serverSource(mute: MuteInfo, playlist: AudioPlaylist, covered: ReadonlySet<number>, timeBase: number | null): Promise<RestoreRange[]> {
    const { enabled, offered } = deps.serverAudio;
    const login = mute.owner?.toLowerCase();
    if (!login) return [];
    if (!enabled && offered) {
      info('server audio off');
      return [];
    }
    const list = await deps.serverChannels();
    if (disposed) return [];
    if (!list) {
      warn('server channels unavailable');
      return [];
    }
    const channel = list.channels.find((item) => item.login.toLowerCase() === login);
    if (!channel) {
      info('server: channel not connected', login);
      return [];
    }
    if (!enabled) {
      const offering = shouldOffer(channel, list.signedIn, playlist, covered);
      info('server offer', offering ? 'queued' : 'skipped', vodId);
      if (offering) showOffer();
      return [];
    }
    if (!mayHaveAccess(channel, list.signedIn)) {
      info('server: no access', login);
      return [];
    }
    const audio = await deps.serverRecording(vodId);
    if (disposed) return [];
    if (!audio) {
      info('server: no recording', vodId);
      return [];
    }
    const serverBase = audio.timeBase ?? timeBase;
    const candidates = buildServerRanges(playlist, audio, covered, serverBase);
    const probes = await Promise.all(candidates.map((range) => deps.probeSegment(range.initUrl, firstRestored(range))));
    if (disposed) return [];
    const restored = withProbedStarts(candidates, probes, serverBase);
    info('server ranges', restored.length, 'of', candidates.length);
    serverRanges = restored;
    if (restored.length) scheduleKeyRefresh(audio.expires);
    return restored;
  }

  function mayHaveAccess(channel: ServerChannel, signedIn: boolean): boolean {
    return channel.mode === 'everyone' || signedIn;
  }

  function shouldOffer(channel: ServerChannel, signedIn: boolean, playlist: AudioPlaylist, covered: ReadonlySet<number>): boolean {
    if (!channel.readyVods.includes(vodId) || !mayHaveAccess(channel, signedIn)) return false;
    return playlist.segments.some((segment) => {
      const number = segment.muted ? segmentNumber(segment.name) : null;
      return number !== null && !covered.has(number);
    });
  }

  function showOffer(): void {
    if (offerClosed) return;
    const answer = (action: 'enable' | 'dismiss'): void => {
      closeOffer();
      deps.answerOffer(action);
    };
    offer = deps.renderOffer(deps.document, {
      onShown: () => {
        info('server offer on the Twitch plate', vodId);
        deps.answerOffer('shown');
      },
      onEnable: () => answer('enable'),
      onDismiss: () => answer('dismiss'),
    });
  }

  function closeOffer(): void {
    offerClosed = true;
    offer?.dispose();
    offer = null;
  }

  function scheduleKeyRefresh(expires: number): void {
    armKeyRefresh(Math.min(MAX_TIMEOUT_MS, Math.max(MIN_KEY_REFRESH_MS, (expires - KEY_REFRESH_LEAD_SEC) * 1000 - deps.now())), false);
  }

  function armKeyRefresh(delay: number, isRetry: boolean): void {
    keyTimer = deps.setTimeout(() => {
      keyTimer = null;
      refreshKey(isRetry).catch((error: unknown) => warn('server key refresh failed', error));
    }, delay);
  }

  async function refreshKey(isRetry: boolean): Promise<void> {
    const audio = await deps.serverRecording(vodId).catch(() => null);
    if (disposed) return;
    if (!audio) {
      if (isRetry) warn('server key not refreshed', vodId);
      else armKeyRefresh(KEY_RETRY_MS, true);
      return;
    }
    withKey(serverRanges, audio);
    scheduleKeyRefresh(audio.expires);
  }

  function playerSettled(lengthSeconds: number): Promise<boolean> {
    const startedAt = deps.now();
    return new Promise((resolve) => {
      const check = (): void => {
        if (disposed) return resolve(false);
        const video = deps.findVideo();
        if (
          !video ||
          (Math.abs(video.duration - lengthSeconds) <= LENGTH_TOLERANCE_SEC &&
            video.readyState >= HAVE_CURRENT_DATA &&
            !video.seeking)
        ) {
          return resolve(true);
        }
        if (deps.now() - startedAt >= SETTLE_TIMEOUT_MS) return resolve(false);
        deps.setTimeout(check, TICK_MS);
      };
      check();
    });
  }

  // Перенесённые из прошлой сессии диапазоны подменяются снова без проверки буфера: там они уже могут лежать со звуком.
  async function redirectRanges(playlist: AudioPlaylist, candidates: RestoreRange[], lengthSeconds: number): Promise<RestoreRange[]> {
    const location = parseCdnLocation(playlist.baseUrl);
    if (!location || !candidates.length || !playlist.renditions.some((name) => name !== 'audio_only')) return [];
    const wasRedirected = candidates.map((range) => restoredNumbers(range).some((number) => carried.has(number)));
    const [verified, settled] = await Promise.all([
      Promise.all(
        candidates.map((range, index) =>
          wasRedirected[index] ? true : deps.segmentsExist(segmentCheckUrls(range, location, playlist.renditions)),
        ),
      ),
      playerSettled(lengthSeconds),
    ]);
    if (disposed) return [];
    if (!settled) warn('player never showed this VOD, using overlay', vodId);
    const video = settled ? deps.findVideo() : null;
    const buffered = video?.buffered
      ? Array.from({ length: video.buffered.length }, (_, i): [number, number] => [video.buffered.start(i), video.buffered.end(i)])
      : [];
    const chosen = candidates.filter(
      (range, index) =>
        wasRedirected[index] || (settled && verified[index] && !(video && rangeMayBeBuffered(range, buffered, video.currentTime))),
    );
    info('redirect candidates', chosen.length, 'of', candidates.length, 'checked', verified.filter(Boolean).length);
    const numbers = chosen.flatMap(restoredNumbers);
    if (!numbers.length) {
      if (redirectedNumbers.length) deps.clearRedirect();
      redirectedNumbers = [];
      return [];
    }
    redirectRequested = true;
    redirectedNumbers = numbers;
    const ok = await deps.installRedirect({ ...location, numbers });
    if (!ok) {
      warn('redirect not installed, using overlay', vodId);
      redirectedNumbers = [];
    }
    return ok ? chosen : [];
  }

  const ready = prepare().catch((error: unknown) => warn('session failed', error));

  return {
    ready,
    redirected: () => [...redirectedNumbers],
    dismissOffer: closeOffer,
    dispose({ keepRedirect = false } = {}) {
      if (disposed) return;
      disposed = true;
      if (timer !== null) deps.clearInterval(timer);
      if (keyTimer !== null) deps.clearTimeout(keyTimer);
      cancelBoundary();
      if (redirectRequested && !keepRedirect) deps.clearRedirect();
      bind(null);
      player?.dispose();
      overlay?.dispose();
      notice?.dispose();
      offer?.dispose();
      player = null;
      overlay = null;
      notice = null;
      offer = null;
    },
  };
}
