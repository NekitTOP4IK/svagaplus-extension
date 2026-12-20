import browser from '../../shared/browser';
import { readDevOverrides } from '../../devtools/seam';
import { BACKEND_URL } from '../../shared/config';
import { getExtensionSettings, getViewerAccount, setExtensionSettings } from '../../shared/storage';
import type { ExtensionSettings } from '../../shared/types';
import { isRedirectRequest } from './redirect';
import { createRedirectManager, type RedirectApi, type RedirectManager } from './redirect-manager';
import { parseServerChannels, parseServerRecording, type ServerChannel } from './server-source';

const CHANNELS_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;
const VOD_ID_RE = /^\d{1,20}$/;

export type VodUnmuteDeps = {
  broadcastSettingsChanged?: (settings: ExtensionSettings) => Promise<void>;
};

let channelsCache: { expiresAt: number; channels: ServerChannel[] } | null = null;

export function clearServerChannelsCache(): void {
  channelsCache = null;
}

type DnrNamespace = Pick<RedirectApi, 'getSessionRules' | 'updateSessionRules'> & {
  isRegexSupported(options: { regex: string; requireCapturing?: boolean }): Promise<{ isSupported: boolean }>;
};

let manager: RedirectManager | null | undefined;

function getManager(): RedirectManager | null {
  if (manager !== undefined) return manager;
  const dnr = (browser as unknown as { declarativeNetRequest?: Partial<DnrNamespace> }).declarativeNetRequest;
  if (!dnr?.getSessionRules || !dnr.updateSessionRules) {
    manager = null;
    return manager;
  }
  manager = createRedirectManager({
    getSessionRules: () => dnr.getSessionRules!(),
    updateSessionRules: (update) => dnr.updateSessionRules!(update),
    hasOrigins: (origins) => browser.permissions.contains({ origins }),
    isRegexSupported: dnr.isRegexSupported
      ? (regex) => dnr.isRegexSupported!({ regex, requireCapturing: true }).then((result) => result.isSupported)
      : undefined,
  });
  return manager;
}

async function fetchServerJson(path: string, token: string | null): Promise<{ status: number; json: unknown }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal: controller.signal,
    });
    if (!res.ok) return { status: res.status, json: null };
    return { status: res.status, json: await res.json() };
  } finally {
    clearTimeout(timeout);
  }
}

async function handleServerChannels(): Promise<unknown> {
  try {
    const settings = await getExtensionSettings();
    if (!settings.vodServerAudioEnabled && settings.vodServerAudioOffered) return { ok: false };
    const token = (await getViewerAccount())?.token ?? null;
    const signedIn = token !== null;
    if (channelsCache && channelsCache.expiresAt > Date.now()) {
      return { ok: true, channels: channelsCache.channels, signedIn };
    }
    const { json } = await fetchServerJson('/api/v3/vod-segments/channels', null);
    const channels = parseServerChannels(json);
    if (!channels) return { ok: false };
    channelsCache = { expiresAt: Date.now() + CHANNELS_TTL_MS, channels };
    return { ok: true, channels, signedIn };
  } catch {
    return { ok: false };
  }
}

async function handleServerRecording(vodId: unknown): Promise<unknown> {
  if (typeof vodId !== 'string' || !VOD_ID_RE.test(vodId)) return { ok: false, status: 0 };
  try {
    const settings = await getExtensionSettings();
    if (!settings.vodServerAudioEnabled) return { ok: false, status: 0 };
    const token = (await getViewerAccount())?.token ?? null;
    const { status, json } = await fetchServerJson(`/api/v3/vod-segments/${vodId}`, token);
    if (status < 200 || status >= 300) return { ok: false, status };
    return { ok: true, audio: parseServerRecording(json, vodId, BACKEND_URL) };
  } catch {
    return { ok: false, status: 0 };
  }
}

async function handleServerOffer(action: unknown, deps: VodUnmuteDeps): Promise<unknown> {
  if (action !== 'shown' && action !== 'enable' && action !== 'dismiss') return { ok: false };
  try {
    const settings = await setExtensionSettings(
      action === 'enable'
        ? { vodServerAudioOffered: true, vodServerAudioEnabled: true }
        : { vodServerAudioOffered: true },
    );
    // Без рассылки: она убирает плашку во всех вкладках, включая ту, где зритель ещё не ответил.
    if (action !== 'shown') await deps.broadcastSettingsChanged?.(settings);
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export function handleVodUnmuteMessage(
  type: string,
  message: object,
  sender: browser.Runtime.MessageSender,
  deps: VodUnmuteDeps = {},
): Promise<unknown> | undefined {
  if (type === 'vodUnmute:serverChannels') return handleServerChannels();
  if (type === 'vodUnmute:serverRecording') return handleServerRecording((message as { vodId?: unknown }).vodId);
  if (type === 'vodUnmute:serverOffer') return handleServerOffer((message as { action?: unknown }).action, deps);
  if (type !== 'vodUnmute:redirect' && type !== 'vodUnmute:clear') return undefined;
  const tabId = sender.tab?.id;
  const current = getManager();
  if (tabId === undefined) return Promise.resolve({ ok: false, reason: 'no tab' });
  if (!current) return Promise.resolve({ ok: false, reason: 'no declarativeNetRequest' });
  if (type === 'vodUnmute:clear') return current.clear(tabId).then(() => ({ ok: true }));
  const request = (message as { request?: unknown }).request;
  if (!isRedirectRequest(request)) return Promise.resolve({ ok: false, reason: 'bad request' });
  return readDevOverrides().then((overrides) =>
    overrides.vodOverlayOnly
      ? current.clear(tabId).then(() => ({ ok: false, reason: 'overlay only' }))
      : current.install(tabId, request),
  );
}

export function startVodUnmuteBackground(): void {
  browser.tabs.onRemoved?.addListener((tabId) => {
    void getManager()?.clear(tabId);
  });
}
