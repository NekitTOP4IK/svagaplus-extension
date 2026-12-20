import { warn } from './log';
import { cacheKey, segmentCache } from './segment-cache';
import {
  parseDecodeTime,
  parseMediaPlaylist,
  parseMuteInfo,
  parseTimescale,
  pickAudioOnlyUrl,
  pickRenditions,
  type AudioPlaylist,
  type MuteInfo,
} from './model';

const GQL_URL = 'https://gql.twitch.tv/gql';
const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const TIMEOUT_MS = 10_000;
const SEGMENT_HEAD_BYTES = 4096;

async function gql(query: string, variables: Record<string, unknown>): Promise<unknown | null> {
  try {
    const response = await fetch(GQL_URL, {
      method: 'POST',
      headers: { 'Client-ID': TWITCH_WEB_CLIENT_ID, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      warn('gql status', response.status);
      return null;
    }
    return await response.json();
  } catch (error) {
    warn('gql failed', error);
    return null;
  }
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) {
      warn('fetch status', response.status, url);
      return null;
    }
    return await response.text();
  } catch (error) {
    warn('fetch failed', url, error);
    return null;
  }
}

export async function fetchMuteInfo(vodId: string): Promise<MuteInfo | null> {
  const response = await gql(
    'query($id:ID!){video(id:$id){lengthSeconds owner{login} muteInfo{mutedSegmentConnection{nodes{offset duration}}}}}',
    { id: vodId },
  );
  return parseMuteInfo(response);
}

function readToken(response: unknown): { value: string; signature: string } | null {
  const token = (response as { data?: { videoPlaybackAccessToken?: { value?: unknown; signature?: unknown } } } | null)
    ?.data?.videoPlaybackAccessToken;
  if (typeof token?.value !== 'string' || typeof token.signature !== 'string') return null;
  return { value: token.value, signature: token.signature };
}

export async function fetchAudioPlaylist(vodId: string): Promise<AudioPlaylist | null> {
  const token = readToken(await gql(
    'query($id:ID!){videoPlaybackAccessToken(id:$id,params:{platform:"web",playerBackend:"mediaplayer",playerType:"site"}){value signature}}',
    { id: vodId },
  ));
  if (!token) {
    warn('no playback token', vodId);
    return null;
  }
  const query = new URLSearchParams({ allow_source: 'true', allow_audio_only: 'true', sig: token.signature, token: token.value });
  const master = await fetchText(`https://usher.ttvnw.net/vod/${encodeURIComponent(vodId)}.m3u8?${query}`);
  const playlistUrl = master ? pickAudioOnlyUrl(master) : null;
  if (!playlistUrl) {
    if (master) warn('no audio_only variant', vodId);
    return null;
  }
  const playlist = await fetchText(playlistUrl);
  return playlist && master ? { ...parseMediaPlaylist(playlist, playlistUrl), renditions: pickRenditions(master) } : null;
}

async function fetchBytes(url: string, limit?: number): Promise<Uint8Array | null> {
  try {
    const response = await fetch(url, {
      headers: limit ? { Range: `bytes=0-${limit - 1}` } : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 200 && response.status !== 206) {
      warn('segment status', response.status, url);
      return null;
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    warn('segment check failed', url, error);
    return null;
  }
}

const timescales = new Map<string, Promise<number | null>>();

function timescaleOf(initUrl: string): Promise<number | null> {
  const key = cacheKey(initUrl);
  let pending = timescales.get(key);
  if (!pending) {
    pending = segmentCache
      .get(initUrl, AbortSignal.timeout(TIMEOUT_MS))
      .then((data) => parseTimescale(new Uint8Array(data)))
      .catch((error: unknown) => {
        warn('init check failed', initUrl, error);
        return null;
      });
    timescales.set(key, pending);
    void pending.then((value) => {
      if (value === null) timescales.delete(key);
    });
  }
  return pending;
}

const CHECK_CONCURRENCY = 12;

export async function segmentsExist(urls: string[]): Promise<boolean> {
  let next = 0;
  let ok = true;
  const worker = async (): Promise<void> => {
    while (ok && next < urls.length) {
      const url = urls[next++];
      if (!(await fetchBytes(url, 1))) ok = false;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, urls.length) }, worker));
  return ok && urls.length > 0;
}

const probes = new Map<string, Promise<{ time: number | null } | null>>();

export function probeSegment(initUrl: string, url: string): Promise<{ time: number | null } | null> {
  const key = `${cacheKey(initUrl)} ${cacheKey(url)}`;
  let pending = probes.get(key);
  if (!pending) {
    pending = readSegmentStart(initUrl, url);
    probes.set(key, pending);
    void pending.then((value) => {
      if (value?.time == null) probes.delete(key);
    });
  }
  return pending;
}

async function readSegmentStart(initUrl: string, url: string): Promise<{ time: number | null } | null> {
  const [timescale, head] = await Promise.all([timescaleOf(initUrl), fetchBytes(url, SEGMENT_HEAD_BYTES)]);
  if (!head) return null;
  const decodeTime = parseDecodeTime(head);
  if (timescale === null || decodeTime === null) {
    warn('no decode time', url);
    return { time: null };
  }
  return { time: decodeTime / timescale };
}
