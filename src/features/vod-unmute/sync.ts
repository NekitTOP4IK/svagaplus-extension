export const MAX_DRIFT_SEC = 0.15;
export const CORRECTION_LIMIT = 3;
export const CORRECTION_WINDOW_MS = 10_000;
export const USER_SEEK_SEC = 1;

export type VideoSnapshot = {
  currentTime: number;
  paused: boolean;
  waiting: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
};
export type AudioSnapshot = { currentTime: number; ready: boolean };
export type SyncRange = { start: number; end: number };
export type SyncState = {
  lastVideoTime: number | null;
  lastTickMs: number | null;
  corrections: number[];
  disabled: number[];
};
export type SyncAction = {
  activeRange: number | null;
  play: boolean;
  seekTo: number | null;
  playbackRate: number;
  volume: number;
  muted: boolean;
};

export const INITIAL_SYNC_STATE: SyncState = { lastVideoTime: null, lastTickMs: null, corrections: [], disabled: [] };

function isUserSeek(video: VideoSnapshot, running: boolean, state: SyncState, nowMs: number): boolean {
  if (state.lastVideoTime === null || state.lastTickMs === null) return true;
  const elapsed = running ? ((nowMs - state.lastTickMs) / 1000) * video.playbackRate : 0;
  return Math.abs(video.currentTime - (state.lastVideoTime + elapsed)) > USER_SEEK_SEC;
}

export function decideSync(
  video: VideoSnapshot,
  audio: AudioSnapshot,
  ranges: SyncRange[],
  state: SyncState,
  nowMs: number,
): { action: SyncAction; state: SyncState } {
  const running = !video.paused && !video.waiting;
  const userSeek = isUserSeek(video, running, state, nowMs);
  const t = video.currentTime;
  const found = ranges.findIndex((range, index) => range.start <= t && t < range.end && !state.disabled.includes(index));
  let activeRange: number | null = found >= 0 ? found : null;
  let seekTo: number | null = null;
  let corrections = state.corrections.filter((at) => nowMs - at < CORRECTION_WINDOW_MS);
  let disabled = state.disabled;

  if (activeRange !== null && Math.abs(audio.currentTime - t) > MAX_DRIFT_SEC) {
    seekTo = t;
    if (!userSeek && audio.ready && running) {
      corrections = [...corrections, nowMs];
      if (corrections.length >= CORRECTION_LIMIT) {
        disabled = [...disabled, activeRange];
        corrections = [];
        activeRange = null;
        seekTo = null;
      }
    }
  }

  return {
    action: {
      activeRange,
      play: activeRange !== null && running,
      seekTo,
      playbackRate: video.playbackRate,
      volume: video.volume,
      muted: video.muted,
    },
    state: { lastVideoTime: t, lastTickMs: nowMs, corrections, disabled },
  };
}
