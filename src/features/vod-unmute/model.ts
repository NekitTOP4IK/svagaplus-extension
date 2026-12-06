export type MuteRange = { offset: number; duration: number };
export type MuteInfo = { lengthSeconds: number; ranges: MuteRange[]; owner: string | null };
export type PlaylistSegment = { name: string; start: number; duration: number; muted: boolean };
export type AudioPlaylist = { baseUrl: string; initUri: string | null; segments: PlaylistSegment[]; renditions: string[] };
export type RestoreSegment = { url: string; start: number; duration: number };
// timeBase — метка времени, которую плеер Twitch считает нулём записи; null, если её не удалось узнать.
export type RestoreRange = {
  start: number;
  end: number;
  playFrom: number;
  leadIn: boolean;
  timeBase: number | null;
  source: 'cdn' | 'server';
  initUrl: string;
  segments: RestoreSegment[];
};

const VOD_PATH_RE = /^\/videos\/(\d+)\/?$/;
const MUTED_RE = /-muted\.(\w+)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseVodIdFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== 'twitch.tv' && !parsed.hostname.endsWith('.twitch.tv')) return null;
    return parsed.pathname.match(VOD_PATH_RE)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function parseMuteInfo(response: unknown): MuteInfo | null {
  const data = isRecord(response) && isRecord(response.data) ? response.data : null;
  const video = data && isRecord(data.video) ? data.video : null;
  if (!video || !isFiniteNumber(video.lengthSeconds)) return null;
  const muteInfo = isRecord(video.muteInfo) ? video.muteInfo : null;
  const connection = muteInfo && isRecord(muteInfo.mutedSegmentConnection) ? muteInfo.mutedSegmentConnection : null;
  const nodes = connection && Array.isArray(connection.nodes) ? connection.nodes : [];
  const ranges = nodes
    .filter((node): node is MuteRange => isRecord(node) && isFiniteNumber(node.offset) && isFiniteNumber(node.duration) && node.duration > 0)
    .map(({ offset, duration }) => ({ offset, duration }));
  const owner = isRecord(video.owner) && typeof video.owner.login === 'string' && video.owner.login ? video.owner.login : null;
  return { lengthSeconds: video.lengthSeconds, ranges, owner };
}

function lines(text: string): string[] {
  return text.split('\n').map((line) => line.trim());
}

export function pickAudioOnlyUrl(masterText: string): string | null {
  const all = lines(masterText);
  const index = all.findIndex((line) => line.startsWith('#EXT-X-STREAM-INF') && line.includes('VIDEO="audio_only"'));
  const url = index >= 0 ? all[index + 1] : undefined;
  return url && !url.startsWith('#') ? url : null;
}

export function pickRenditions(masterText: string): string[] {
  const all = lines(masterText);
  const names = all.flatMap((line, index) => {
    if (!line.startsWith('#EXT-X-STREAM-INF')) return [];
    const url = all[index + 1];
    const parts = url && !url.startsWith('#') ? url.split('?')[0].split('/') : [];
    return parts.length >= 2 && parts[parts.length - 2] ? [parts[parts.length - 2]] : [];
  });
  return [...new Set(names)];
}

export function parseMediaPlaylist(text: string, playlistUrl: string): AudioPlaylist {
  const baseUrl = playlistUrl.slice(0, playlistUrl.lastIndexOf('/') + 1);
  let initUri: string | null = null;
  const segments: PlaylistSegment[] = [];
  let start = 0;
  let duration = 0;
  for (const line of lines(text)) {
    if (line.startsWith('#EXT-X-MAP')) {
      initUri = line.match(/URI="([^"]+)"/)?.[1] ?? null;
    } else if (line.startsWith('#EXTINF:')) {
      duration = parseFloat(line.slice('#EXTINF:'.length));
    } else if (line && !line.startsWith('#')) {
      segments.push({ name: line, start, duration, muted: MUTED_RE.test(line) });
      start += duration;
    }
  }
  return { baseUrl, initUri, segments, renditions: [] };
}

export function unmutedName(name: string): string | null {
  return MUTED_RE.test(name) ? name.replace(MUTED_RE, '-unmuted.$1') : null;
}

export function buildCdnRanges(playlist: AudioPlaylist, mute: MuteRange[]): RestoreRange[] {
  if (!playlist.initUri) return [];
  const initUrl = playlist.baseUrl + playlist.initUri;
  const ranges: RestoreRange[] = [];
  const toRestore = (segment: PlaylistSegment): RestoreSegment => ({
    url: playlist.baseUrl + (unmutedName(segment.name) ?? segment.name),
    start: segment.start,
    duration: segment.duration,
  });
  for (const { offset, duration } of mute) {
    const end = offset + duration;
    const first = playlist.segments.findIndex(
      (segment) => segment.muted && segment.start < end && segment.start + segment.duration > offset,
    );
    if (first < 0) continue;
    const muted = playlist.segments
      .slice(first)
      .filter((segment) => segment.muted && segment.start < end && segment.start + segment.duration > offset);
    // Предыдущий сегмент играется без звука, пока прогревается аудиоконвейер браузера: холодный play() молчит ~0,3 с.
    const lead = first > 0 ? [playlist.segments[first - 1]] : [];
    const segments = [...lead, ...muted].map(toRestore);
    const last = segments[segments.length - 1];
    ranges.push({
      start: muted[0].start,
      end: last.start + last.duration,
      playFrom: segments[0].start,
      leadIn: lead.length > 0,
      timeBase: null,
      source: 'cdn',
      initUrl,
      segments,
    });
  }
  return ranges;
}

type Box = { start: number; end: number };

function findBox(bytes: Uint8Array, path: string[], from = 0, to = bytes.length): Box | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = from;
  while (offset + 8 <= to) {
    let size = view.getUint32(offset);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > to) return null;
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = to - offset;
    }
    if (size < header) return null;
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    // Скачиваем только начало сегмента, поэтому mdat и сам moof могут быть обрезаны.
    const end = Math.min(offset + size, to);
    if (type === path[0]) {
      return path.length === 1 ? { start: offset + header, end } : findBox(bytes, path.slice(1), offset + header, end);
    }
    offset += size;
  }
  return null;
}

export function parseTimescale(init: Uint8Array): number | null {
  const box = findBox(init, ['moov', 'trak', 'mdia', 'mdhd']);
  if (!box) return null;
  const view = new DataView(init.buffer, init.byteOffset, init.byteLength);
  const offset = box.start + (init[box.start] === 1 ? 20 : 12);
  return offset + 4 <= box.end ? view.getUint32(offset) || null : null;
}

export function parseDecodeTime(segment: Uint8Array): number | null {
  const box = findBox(segment, ['moof', 'traf', 'tfdt']);
  if (!box) return null;
  const view = new DataView(segment.buffer, segment.byteOffset, segment.byteLength);
  const offset = box.start + 4;
  if (segment[box.start] === 1) return offset + 8 <= box.end ? Number(view.getBigUint64(offset)) : null;
  return offset + 4 <= box.end ? view.getUint32(offset) : null;
}
