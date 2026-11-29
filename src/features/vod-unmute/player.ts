import { warn } from './log';
import type { RestoreRange, RestoreSegment } from './model';

const AUDIO_MIME = 'audio/mp4; codecs="mp4a.40.2"';
const TIMEOUT_MS = 15_000;

export interface RangePlayer {
  readonly element: HTMLAudioElement;
  readonly loaded: RestoreRange | null;
  load(range: RestoreRange, fromTime: number): Promise<boolean | null>;
  dispose(): void;
}

export const AHEAD_SEC = 60;
const BEHIND_SEC = 30;
const EVENT_TIMEOUT_MS = 10_000;

export function waitForEvent(target: EventTarget, name: string, timeoutMs = EVENT_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    const onEvent = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      target.removeEventListener(name, onEvent);
      reject(new Error(`${name} timed out`));
    }, timeoutMs);
    target.addEventListener(name, onEvent, { once: true });
  });
}

function bufferOp(buffer: SourceBuffer, op: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (error?: unknown): void => {
      clearTimeout(timer);
      buffer.removeEventListener('updateend', onEnd);
      buffer.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onEnd = (): void => finish();
    const onError = (): void => finish(new Error('SourceBuffer error'));
    const timer = setTimeout(() => finish(new Error('SourceBuffer timed out')), EVENT_TIMEOUT_MS);
    buffer.addEventListener('updateend', onEnd);
    buffer.addEventListener('error', onError);
    try {
      op();
    } catch (error) {
      finish(error);
    }
  });
}

// AbortSignal.any появился только в Firefox 124, а поддерживаем с 115.
function withTimeout(signal: AbortSignal): AbortSignal {
  const combined = new AbortController();
  const timer = setTimeout(() => combined.abort(), TIMEOUT_MS);
  signal.addEventListener('abort', () => combined.abort(), { once: true });
  combined.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return combined.signal;
}

async function download(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal: withTimeout(signal) });
  if (response.status !== 200) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.arrayBuffer();
}

async function downloadWithRetry(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  try {
    return await download(url, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return download(url, signal);
  }
}

export function planSegments(
  segments: RestoreSegment[],
  appended: ReadonlySet<number>,
  fromTime: number,
  aheadSec = AHEAD_SEC,
): number[] {
  const plan: number[] = [];
  segments.forEach((segment, index) => {
    if (appended.has(index)) return;
    if (segment.start + segment.duration > fromTime && segment.start < fromTime + aheadSec) plan.push(index);
  });
  return plan;
}

type ActiveLoad = {
  range: RestoreRange;
  buffer: SourceBuffer;
  signal: AbortSignal;
  appended: Set<number>;
  wanted: number;
  busy: boolean;
};

export function createRangePlayer(): RangePlayer {
  const element = document.createElement('audio');
  element.style.display = 'none';
  element.preload = 'auto';
  document.documentElement.append(element);

  let loaded: RestoreRange | null = null;
  let target: RestoreRange | null = null;
  let pending: Promise<boolean | null> | null = null;
  let controller: AbortController | null = null;
  let objectUrl: string | null = null;
  let active: ActiveLoad | null = null;
  const failed = new Set<RestoreRange>();

  function reset(): void {
    controller?.abort();
    controller = null;
    loaded = null;
    target = null;
    pending = null;
    active = null;
    element.pause();
    element.removeAttribute('src');
    element.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }

  async function appendIndex(state: ActiveLoad, index: number): Promise<void> {
    const segment = state.range.segments[index];
    const data = await downloadWithRetry(segment.url, state.signal);
    if (state.signal.aborted) return;
    await bufferOp(state.buffer, () => {
      if (state.range.timeBase === null) state.buffer.timestampOffset = segment.start;
      state.buffer.appendBuffer(data);
    });
    state.appended.add(index);
  }

  async function trim(state: ActiveLoad): Promise<void> {
    const cutoff = state.wanted - BEHIND_SEC;
    const { buffered } = state.buffer;
    if (!buffered.length || cutoff <= buffered.start(0)) return;
    await bufferOp(state.buffer, () => state.buffer.remove(buffered.start(0), cutoff));
    state.range.segments.forEach((segment, index) => {
      if (segment.start + segment.duration <= cutoff) state.appended.delete(index);
    });
  }

  function topUp(state: ActiveLoad, fromTime: number): void {
    state.wanted = fromTime;
    if (state.busy) return;
    state.busy = true;
    void (async () => {
      try {
        for (;;) {
          if (state.signal.aborted) return;
          const next = planSegments(state.range.segments, state.appended, state.wanted)[0];
          if (next === undefined) break;
          await appendIndex(state, next);
        }
        if (!state.signal.aborted) await trim(state);
      } catch (error) {
        if (state.signal.aborted) return;
        warn('range loading failed', error);
        failed.add(state.range);
        reset();
      } finally {
        state.busy = false;
      }
    })();
  }

  async function start(range: RestoreRange, fromTime: number, signal: AbortSignal): Promise<boolean | null> {
    if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported(AUDIO_MIME)) return false;
    const source = new MediaSource();
    objectUrl = URL.createObjectURL(source);
    element.src = objectUrl;
    await waitForEvent(source, 'sourceopen');
    if (signal.aborted) return null;
    const buffer = source.addSourceBuffer(AUDIO_MIME);
    // С известной базой звук ложится по своим меткам времени, как у видео Twitch; без неё — встык по плейлисту.
    if (range.timeBase === null) buffer.mode = 'sequence';
    else buffer.timestampOffset = -range.timeBase;
    const init = await downloadWithRetry(range.initUrl, signal);
    if (signal.aborted) return null;
    await bufferOp(buffer, () => buffer.appendBuffer(init));

    const state: ActiveLoad = { range, buffer, signal, appended: new Set(), wanted: fromTime, busy: false };
    const first = planSegments(range.segments, state.appended, fromTime)[0];
    if (first === undefined) return false;
    await appendIndex(state, first);
    if (signal.aborted) return null;
    active = state;
    loaded = range;
    topUp(state, fromTime);
    return true;
  }

  return {
    element,
    get loaded() {
      return loaded;
    },
    load(range, fromTime) {
      if (failed.has(range)) return Promise.resolve(false);
      if (loaded === range && active) {
        topUp(active, fromTime);
        return Promise.resolve(true);
      }
      if (target === range && pending) return pending;
      reset();
      target = range;
      const current = new AbortController();
      controller = current;
      pending = start(range, fromTime, current.signal).catch((error) => {
        if (current.signal.aborted) return null;
        warn('range load failed', error);
        failed.add(range);
        return false;
      });
      return pending;
    },
    dispose() {
      reset();
      element.remove();
    },
  };
}
