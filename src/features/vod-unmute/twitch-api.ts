import { warn } from './log';
import { parseMediaPlaylist, parseMuteInfo, pickAudioOnlyUrl, type AudioPlaylist, type MuteInfo } from './model';

const GQL_URL = 'https://gql.twitch.tv/gql';
// Публичный Client-ID веб-плеера Twitch: с ним GQL отдаёт muteInfo и токен воспроизведения анонимно.
const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const TIMEOUT_MS = 10_000;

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
    'query($id:ID!){video(id:$id){lengthSeconds muteInfo{mutedSegmentConnection{nodes{offset duration}}}}}',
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
  return playlist ? parseMediaPlaylist(playlist, playlistUrl) : null;
}

export async function isReachable(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status !== 200) warn('segment status', response.status, url);
    return response.status === 200;
  } catch (error) {
    warn('segment check failed', url, error);
    return false;
  }
}
