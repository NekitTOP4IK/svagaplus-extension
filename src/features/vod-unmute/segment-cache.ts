const MAX_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export type SegmentCache = { get(url: string, signal: AbortSignal): Promise<ArrayBuffer> };

// Подпись сервера Свага+ (e, k) меняется от сессии к сессии, а содержимое сегмента — нет.
export function cacheKey(url: string): string {
  const cut = url.indexOf('?');
  return cut < 0 ? url : url.slice(0, cut);
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

const globalFetch: FetchLike = (url, init) => fetch(url, init);

export function createSegmentCache({ fetch: fetchImpl = globalFetch, maxBytes = MAX_BYTES }: { fetch?: FetchLike; maxBytes?: number } = {}): SegmentCache {
  const stored = new Map<string, ArrayBuffer>();
  const pending = new Map<string, Promise<ArrayBuffer>>();
  let total = 0;

  async function download(url: string): Promise<ArrayBuffer> {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status !== 200) throw new Error(`HTTP ${response.status} for ${url}`);
    return response.arrayBuffer();
  }

  function remember(key: string, data: ArrayBuffer): void {
    stored.set(key, data);
    total += data.byteLength;
    for (const [oldKey, oldData] of stored) {
      if (total <= maxBytes || oldKey === key) break;
      stored.delete(oldKey);
      total -= oldData.byteLength;
    }
  }

  // Обрыв загрузки одним участком сеть не отменяет: при перемотках туда-обратно ответ пригодится.
  function shared(url: string, key: string): Promise<ArrayBuffer> {
    let request = pending.get(key);
    if (!request) {
      request = download(url)
        .catch(() => download(url))
        .then((data) => {
          remember(key, data);
          return data;
        })
        .finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return request;
  }

  return {
    get(url, signal) {
      const key = cacheKey(url);
      const hit = stored.get(key);
      if (hit) {
        stored.delete(key);
        stored.set(key, hit);
        return signal.aborted ? Promise.reject(abortError()) : Promise.resolve(hit);
      }
      return untilAborted(shared(url, key), signal);
    },
  };
}

export const segmentCache = createSegmentCache();
