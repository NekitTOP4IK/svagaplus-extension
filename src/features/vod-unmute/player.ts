import type { RestoreRange, RestoreSegment } from './model';

const AUDIO_MIME = 'audio/mp4; codecs="mp4a.40.2"';
const TIMEOUT_MS = 15_000;

export interface RangePlayer {
  readonly element: HTMLAudioElement;
  readonly loaded: RestoreRange | null;
  load(range: RestoreRange, fromTime: number): Promise<boolean | null>;
  dispose(): void;
}

function warn(...args: unknown[]): void {
  console.warn('[Svaga+]', 'vod-unmute', ...args);
}

function once(target: EventTarget, name: string): Promise<void> {
  return new Promise((resolve) => target.addEventListener(name, () => resolve(), { once: true }));
}

async function append(buffer: SourceBuffer, data: ArrayBuffer): Promise<void> {
  const done = Promise.race([
    once(buffer, 'updateend'),
    once(buffer, 'error').then(() => {
      throw new Error('appendBuffer failed');
    }),
  ]);
  buffer.appendBuffer(data);
  await done;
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

function loadOrder(segments: RestoreSegment[], fromTime: number): RestoreSegment[] {
  const index = segments.findIndex((segment) => fromTime < segment.start + segment.duration);
  const first = index < 0 ? 0 : index;
  return [...segments.slice(first), ...segments.slice(0, first)];
}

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

  function reset(): void {
    controller?.abort();
    controller = null;
    loaded = null;
    target = null;
    pending = null;
    element.pause();
    element.removeAttribute('src');
    element.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }

  async function start(range: RestoreRange, fromTime: number, signal: AbortSignal): Promise<boolean | null> {
    if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported(AUDIO_MIME)) return false;
    const source = new MediaSource();
    objectUrl = URL.createObjectURL(source);
    element.src = objectUrl;
    await once(source, 'sourceopen');
    if (signal.aborted) return null;
    const buffer = source.addSourceBuffer(AUDIO_MIME);
    buffer.mode = 'sequence';
    await append(buffer, await download(range.initUrl, signal));

    const order = loadOrder(range.segments, fromTime);
    const appendSegment = async (segment: RestoreSegment): Promise<void> => {
      const data = await download(segment.url, signal);
      if (signal.aborted) return;
      buffer.timestampOffset = segment.start;
      await append(buffer, data);
    };

    await appendSegment(order[0]);
    if (signal.aborted) return null;
    loaded = range;

    void (async () => {
      try {
        for (const segment of order.slice(1)) {
          if (signal.aborted) return;
          await appendSegment(segment);
        }
        if (!signal.aborted && source.readyState === 'open') source.endOfStream();
      } catch (error) {
        if (!signal.aborted) warn('range partly loaded', error);
      }
    })();
    return true;
  }

  return {
    element,
    get loaded() {
      return loaded;
    },
    load(range, fromTime) {
      if (loaded === range) return Promise.resolve(true);
      if (target === range && pending) return pending;
      reset();
      target = range;
      const current = new AbortController();
      controller = current;
      pending = start(range, fromTime, current.signal).catch((error) => {
        if (current.signal.aborted) return null;
        warn('range load failed', error);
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
