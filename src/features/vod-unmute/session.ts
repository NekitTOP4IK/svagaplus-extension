import { info, warn } from './log';
import { buildCdnRanges, type AudioPlaylist, type MuteInfo, type RestoreRange } from './model';
import type { RangePlayer } from './player';
import type { renderSeekbarRanges } from './seekbar';
import { decideSync, INITIAL_SYNC_STATE, type SyncState } from './sync';

export const PRELOAD_SEC = 20;
export const TICK_MS = 250;

const HAVE_FUTURE_DATA = 3;
const VIDEO_EVENTS = ['pause', 'play', 'playing', 'seeking', 'seeked', 'ratechange', 'waiting', 'volumechange'];

export type SessionDeps = {
  fetchMuteInfo: (vodId: string) => Promise<MuteInfo | null>;
  fetchAudioPlaylist: (vodId: string) => Promise<AudioPlaylist | null>;
  isReachable: (url: string) => Promise<boolean>;
  createPlayer: () => RangePlayer;
  renderSeekbar: typeof renderSeekbarRanges;
  findVideo: () => HTMLVideoElement | null;
  setInterval: (handler: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
  now: () => number;
  document: Document;
  currentVodId: () => string | null;
};

export function startVodSession(vodId: string, deps: SessionDeps): { dispose(): void; ready: Promise<void> } {
  let disposed = false;
  let timer: unknown = null;
  let player: RangePlayer | null = null;
  let overlay: ReturnType<typeof renderSeekbarRanges> | null = null;
  let boundVideo: HTMLVideoElement | null = null;
  let ranges: RestoreRange[] = [];
  let sync: SyncState = INITIAL_SYNC_STATE;

  const usable = (index: number): boolean => !sync.disabled.includes(index);

  function refreshSeekbar(): void {
    overlay?.update(ranges.filter((_, index) => usable(index)).map(({ start, end, source }) => ({ start, end, source })));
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
    // Twitch переиспользует тот же <video> после SPA-перехода, а смену адреса мы видим с задержкой.
    if (deps.currentVodId() !== vodId) {
      if (!element.paused) element.pause();
      return;
    }
    const time = video.currentTime;

    const target = targetRange(time);
    if (target) {
      void current.load(target, Math.max(time, target.start)).then((ok) => {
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
    if (sync.disabled.length !== before) refreshSeekbar();

    element.volume = action.volume;
    element.muted = action.muted;
    const active = action.activeRange === null ? null : ranges[action.activeRange];
    if (!active || current.loaded !== active) {
      if (!element.paused) element.pause();
      return;
    }
    element.playbackRate = action.playbackRate;
    if (action.seekTo !== null) element.currentTime = action.seekTo;
    if (action.play && element.paused) {
      element.play().catch((error: unknown) => warn('play rejected', error));
    } else if (!action.play && !element.paused) {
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
    if (!playlist.initUri) {
      info('TS playlist, Twitch CDN has no originals', vodId);
      return;
    }
    const candidates = buildCdnRanges(playlist, mute.ranges);
    const reachable = await Promise.all(candidates.map((range) => deps.isReachable(range.segments[0].url)));
    if (disposed) return;
    ranges = candidates.filter((_, index) => reachable[index]);
    info('restorable ranges', ranges.length, 'of', candidates.length);
    if (!ranges.length) return;
    overlay = deps.renderSeekbar(deps.document, mute.lengthSeconds, ranges.map(({ start, end, source }) => ({ start, end, source })));
    player = deps.createPlayer();
    timer = deps.setInterval(tick, TICK_MS);
  }

  const ready = prepare().catch((error: unknown) => warn('session failed', error));

  return {
    ready,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (timer !== null) deps.clearInterval(timer);
      bind(null);
      player?.dispose();
      overlay?.dispose();
      player = null;
      overlay = null;
    },
  };
}
