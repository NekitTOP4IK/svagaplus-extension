export const MAX_DRIFT_SEC = 0.15;
export const CORRECTION_LIMIT = 3;
export const CORRECTION_WINDOW_MS = 10_000;
export const USER_SEEK_SEC = 1;
export const WARMUP_SEC = 2;
// Таймер срабатывает на миллисекунды позже нужного: лучше включиться чуть раньше, чем оставить дыру.
export const AUDIBLE_EARLY_SEC = 0.002;
const ALIGN_SEC = 0.005;
const NUDGE_HORIZON_SEC = 0.5;
const MAX_NUDGE = 0.05;

export type VideoSnapshot = {
  currentTime: number;
  paused: boolean;
  waiting: boolean;
  playbackRate: number;
  volume: number;
  muted: boolean;
};
export type AudioSnapshot = { currentTime: number; ready: boolean };
export type SyncRange = { start: number; end: number; playFrom: number };
export type SyncState = {
  lastVideoTime: number | null;
  lastTickMs: number | null;
  corrections: number[];
  disabled: number[];
};
export type SyncAction = {
  activeRange: number | null;
  play: boolean;
  audible: boolean;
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
  const warmFrom = (range: SyncRange): number => Math.max(range.playFrom, range.start - WARMUP_SEC);
  const found = ranges.findIndex((range, index) => warmFrom(range) <= t && t < range.end && !state.disabled.includes(index));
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

  const audible = activeRange !== null && t >= ranges[activeRange].start - AUDIBLE_EARLY_SEC;
  let playbackRate = video.playbackRate;
  // Пока звук не слышен, расхождение убирается скоростью: перемотка снова дала бы холодный старт.
  const drift = audio.currentTime - t;
  if (activeRange !== null && !audible && seekTo === null && Math.abs(drift) > ALIGN_SEC) {
    playbackRate *= 1 - Math.min(MAX_NUDGE, Math.max(-MAX_NUDGE, drift / NUDGE_HORIZON_SEC));
  }

  return {
    action: {
      activeRange,
      play: activeRange !== null && running,
      audible,
      seekTo,
      playbackRate,
      volume: video.volume,
      muted: video.muted,
    },
    state: { lastVideoTime: t, lastTickMs: nowMs, corrections, disabled },
  };
}
