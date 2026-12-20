import type { AudioPlaylist, RestoreRange, RestoreSegment } from './model';

export type ServerChannel = { login: string; mode: 'everyone' | 'subscribers'; readyVods: string[] };
export type ServerAudio = {
  baseUrl: string;
  query: string;
  init: string;
  timeBase: number | null;
  segments: number[];
  leadIn: number[];
  expires: number;
};

const INIT_RE = /^[\w.-]{1,64}\.mp4$/;
const SEGMENT_NAME_RE = /^(\d{1,6})(?:-(?:un)?muted)?\.(?:ts|mp4)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isSegmentNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function parseServerChannels(json: unknown): ServerChannel[] | null {
  const data = isRecord(json) && json.success === true && isRecord(json.data) ? json.data : null;
  if (!data || !Array.isArray(data.items)) return null;
  return data.items.flatMap((item): ServerChannel[] => {
    if (!isRecord(item) || typeof item.login !== 'string' || !item.login) return [];
    if (item.vod !== 'everyone' && item.vod !== 'subscribers') return [];
    if (!Array.isArray(item.ready_vods)) return [];
    const readyVods = item.ready_vods.flatMap((vod): string[] =>
      (typeof vod === 'number' && Number.isFinite(vod)) || (typeof vod === 'string' && vod) ? [String(vod)] : [],
    );
    return [{ login: item.login, mode: item.vod, readyVods }];
  });
}

export function parseServerRecording(json: unknown, vodId: string, backendUrl: string): ServerAudio | null {
  const data = isRecord(json) && isRecord(json.data) ? json.data : null;
  const audio = data && isRecord(data.audio) ? data.audio : null;
  if (!data || !audio) return null;
  const { init, segments, lead_in: leadIn } = audio;
  const timeBase = audio.time_base ?? null;
  if (typeof init !== 'string' || !INIT_RE.test(init)) return null;
  if (!Array.isArray(segments) || !segments.every(isSegmentNumber)) return null;
  if (!Array.isArray(leadIn) || !leadIn.every(isSegmentNumber)) return null;
  if (timeBase !== null && !isFiniteNumber(timeBase)) return null;
  if (!isFiniteNumber(data.expires) || typeof data.key !== 'string' || !data.key) return null;
  return {
    baseUrl: `${backendUrl.replace(/\/+$/, '')}/api/v3/vod-segments/${encodeURIComponent(vodId)}/audio_only/`,
    query: `e=${data.expires}&k=${encodeURIComponent(data.key)}`,
    init,
    timeBase,
    segments,
    leadIn,
    expires: data.expires,
  };
}

export function segmentNumber(name: string): number | null {
  const match = name.match(SEGMENT_NAME_RE);
  return match ? Number(match[1]) : null;
}

export function buildServerRanges(
  playlist: AudioPlaylist,
  audio: ServerAudio,
  covered: ReadonlySet<number>,
  timeBase: number | null,
): RestoreRange[] {
  const byNumber = new Map<number, RestoreSegment>();
  const muted = new Set<number>();
  for (const segment of playlist.segments) {
    const number = segmentNumber(segment.name);
    if (number === null) continue;
    byNumber.set(number, { url: '', start: segment.start, duration: segment.duration });
    if (segment.muted) muted.add(number);
  }
  const leadIn = new Set(audio.leadIn);
  // Список сервера может отстать от Twitch: сегмент, который Twitch вернул со звуком, оверлей не играет.
  const wanted = [...new Set(audio.segments)].filter((n) => !covered.has(n) && muted.has(n)).sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const n of wanted) {
    const group = groups[groups.length - 1];
    if (group && group[group.length - 1] === n - 1) group.push(n);
    else groups.push([n]);
  }
  const toRestore = (n: number): RestoreSegment => ({
    ...(byNumber.get(n) as RestoreSegment),
    url: `${audio.baseUrl}${n}.mp4?${audio.query}`,
  });
  return groups.map((group) => {
    const lead = leadIn.has(group[0] - 1) && byNumber.has(group[0] - 1) ? [group[0] - 1] : [];
    const segments = [...lead, ...group].map(toRestore);
    const last = segments[segments.length - 1];
    return {
      start: (byNumber.get(group[0]) as RestoreSegment).start,
      end: last.start + last.duration,
      playFrom: segments[0].start,
      leadIn: lead.length > 0,
      timeBase,
      source: 'server',
      initUrl: `${audio.baseUrl}${audio.init}?${audio.query}`,
      segments,
    };
  });
}

function replaceQuery(url: string, query: string): string {
  const cut = url.indexOf('?');
  return `${cut < 0 ? url : url.slice(0, cut)}?${query}`;
}

export function withKey(ranges: RestoreRange[], audio: ServerAudio): void {
  for (const range of ranges) {
    if (range.source !== 'server') continue;
    range.initUrl = replaceQuery(range.initUrl, audio.query);
    for (const segment of range.segments) segment.url = replaceQuery(segment.url, audio.query);
  }
}
