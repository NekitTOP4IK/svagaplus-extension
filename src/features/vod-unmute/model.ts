export type MuteRange = { offset: number; duration: number };
export type MuteInfo = { lengthSeconds: number; ranges: MuteRange[] };
export type PlaylistSegment = { name: string; start: number; duration: number; muted: boolean };
export type AudioPlaylist = { baseUrl: string; initUri: string | null; segments: PlaylistSegment[] };
export type RestoreSegment = { url: string; start: number; duration: number };
export type RestoreRange = { start: number; end: number; source: 'cdn'; initUrl: string; segments: RestoreSegment[] };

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
  return { lengthSeconds: video.lengthSeconds, ranges };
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
  return { baseUrl, initUri, segments };
}

export function unmutedName(name: string): string | null {
  return MUTED_RE.test(name) ? name.replace(MUTED_RE, '-unmuted.$1') : null;
}

export function buildCdnRanges(playlist: AudioPlaylist, mute: MuteRange[]): RestoreRange[] {
  if (!playlist.initUri) return [];
  const initUrl = playlist.baseUrl + playlist.initUri;
  const ranges: RestoreRange[] = [];
  for (const { offset, duration } of mute) {
    const end = offset + duration;
    const segments = playlist.segments
      .filter((segment) => segment.muted && segment.start < end && segment.start + segment.duration > offset)
      .map((segment) => ({
        url: playlist.baseUrl + unmutedName(segment.name),
        start: segment.start,
        duration: segment.duration,
      }));
    if (!segments.length) continue;
    const last = segments[segments.length - 1];
    ranges.push({ start: segments[0].start, end: last.start + last.duration, source: 'cdn', initUrl, segments });
  }
  return ranges;
}
