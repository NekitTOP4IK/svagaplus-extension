export type CdnLocation = { host: string; vodPath: string };
export type RedirectRequest = CdnLocation & { numbers: string[] };

export type RedirectRule = {
  id: number;
  priority: number;
  action: { type: 'redirect'; redirect: { regexSubstitution: string } };
  condition: { regexFilter: string; resourceTypes: Array<'xmlhttprequest' | 'media' | 'other'>; tabIds: number[] };
};

// Chrome отклоняет regex-правило, если оно после компиляции занимает больше ~2 КБ, поэтому номеров в правиле
// столько, сколько пропустит isRegexSupported, а от пути записи берётся только начальный хеш.
export const NUMBERS_PER_RULE_STEPS = [8, 4, 2, 1];
const PATH_TOKEN_LENGTH = 20;
const MAX_NUMBERS = 5000;
// Плеер мог уже запросить сегмент сразу за буфером: сегменты Twitch длятся 10 с.
const LOOKAHEAD_SEC = 12;
// Встав на позицию, плеер Twitch за секунду набирает ~40 с вперёд, и буфер в снимке отстаёт от запросов.
const START_AHEAD_SEC = 50;

const HOST_RE = /^[a-z0-9.-]+$/i;
const VOD_PATH_RE = /^[\w-]+$/;
const NUMBER_RE = /^\d{1,6}$/;
const RESTORED_RE = /\/(\d+)-unmuted\.mp4$/;

export function parseCdnLocation(baseUrl: string): CdnLocation | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.protocol !== 'https:' || parts.length !== 2 || !VOD_PATH_RE.test(parts[0])) return null;
  return { host: url.hostname, vodPath: parts[0] };
}

export function restoredNumber(url: string): string | null {
  return url.match(RESTORED_RE)?.[1] ?? null;
}

export function isRedirectRequest(value: unknown): value is RedirectRequest {
  if (typeof value !== 'object' || value === null) return false;
  const { host, vodPath, numbers } = value as Record<string, unknown>;
  return (
    typeof host === 'string' &&
    HOST_RE.test(host) &&
    typeof vodPath === 'string' &&
    VOD_PATH_RE.test(vodPath) &&
    Array.isArray(numbers) &&
    numbers.length > 0 &&
    numbers.length <= MAX_NUMBERS &&
    numbers.every((number) => typeof number === 'string' && NUMBER_RE.test(number))
  );
}

// Путь рендиции сохраняется: в сегменте лежат её видео и её init, на другую рендицию подменять нельзя.
export function buildRedirectRules(
  request: RedirectRequest,
  tabId: number,
  firstId: number,
  perRule = NUMBERS_PER_RULE_STEPS[0],
): RedirectRule[] {
  const rules: RedirectRule[] = [];
  const pathToken = request.vodPath.slice(0, PATH_TOKEN_LENGTH);
  for (let index = 0; index < request.numbers.length; index += perRule) {
    const numbers = request.numbers.slice(index, index + perRule);
    rules.push({
      id: firstId + rules.length,
      priority: 1,
      action: { type: 'redirect', redirect: { regexSubstitution: '\\1\\2-unmuted.mp4' } },
      condition: {
        regexFilter: `^(https://[^/]+/${pathToken}[^/]*/[^/]+/)(${numbers.join('|')})-muted\\.mp4`,
        resourceTypes: ['xmlhttprequest', 'media', 'other'],
        tabIds: [tabId],
      },
    });
  }
  return rules;
}

// 403 на подменённом сегменте роняет плеер Twitch целиком, поэтому каждая рендиция проверяется заранее.
export function segmentCheckUrls(
  range: { leadIn: boolean; segments: Array<{ url: string }> },
  location: CdnLocation,
  renditions: string[],
): string[] {
  const names = range.segments.slice(range.leadIn ? 1 : 0).map(({ url }) => url.slice(url.lastIndexOf('/') + 1));
  if (!names.length) return [];
  const at = (rendition: string, name: string): string => `https://${location.host}/${location.vodPath}/${rendition}/${name}`;
  const edges = [...new Set([names[0], names[names.length - 1]])];
  return renditions.flatMap((rendition) =>
    (rendition === 'audio_only' ? names : edges).map((name) => at(rendition, name)),
  );
}

export function rangeMayBeBuffered(
  range: { start: number; end: number },
  buffered: Array<[number, number]>,
  currentTime: number,
): boolean {
  const spans: Array<[number, number]> = [
    ...buffered.map(([start, end]): [number, number] => [start, end + LOOKAHEAD_SEC]),
    [currentTime, currentTime + START_AHEAD_SEC],
  ];
  return spans.some(([start, end]) => range.start < end && range.end > start);
}
