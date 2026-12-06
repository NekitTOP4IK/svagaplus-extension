import browser from '../shared/browser';
import { getExtensionSettings } from '../shared/storage';
import { inspectViewer, refreshCurrentChannel, startTributeBadgesContent } from '../features/tribute-badges';
import { startSocialRatingContent } from '../features/social-rating';
import { startChatNotices } from '../features/banners';
import { startBannerStream } from '../features/banners/stream';
import { dismissServerOffer, restartVodSession, startVodUnmuteContent, stopVodUnmuteContent, type RedirectChannel, type ServerSource } from '../features/vod-unmute';
import type { ServerAudio, ServerChannel } from '../features/vod-unmute/server-source';
import { startDevtoolsContent } from '../devtools/seam';

let socialRatingStarted = false;

function maybeStartSocialRating(enabled: boolean): void {
  if (!enabled || socialRatingStarted) return;
  socialRatingStarted = true;
  try {
    startSocialRatingContent();
  } catch {
    socialRatingStarted = false;
  }
}

const vodRedirect: RedirectChannel = {
  install: (request) =>
    browser.runtime
      .sendMessage({ type: 'vodUnmute:redirect', request })
      .then((response: unknown) => {
        const result = response as { ok?: unknown; reason?: unknown } | undefined;
        if (result?.ok === true) return true;
        console.warn('[Svaga+ vod-unmute]', 'redirect refused:', result?.reason ?? 'no response');
        return false;
      })
      .catch((error: unknown) => {
        console.warn('[Svaga+ vod-unmute]', 'redirect message failed', error);
        return false;
      }),
  clear: () => {
    browser.runtime.sendMessage({ type: 'vodUnmute:clear' }).catch(() => undefined);
  },
};

let serverSettings = { enabled: false, offered: false };
let vodUnmuteActive = false;

function ask(message: unknown): Promise<Record<string, unknown> | null> {
  return browser.runtime
    .sendMessage(message)
    .then((response: unknown) => {
      const reply = response as Record<string, unknown> | undefined;
      return reply && reply.ok === true ? reply : null;
    })
    .catch(() => null);
}

const vodServer: ServerSource = {
  settings: () => ({ ...serverSettings }),
  channels: async () => {
    const reply = await ask({ type: 'vodUnmute:serverChannels' });
    if (!reply) return null;
    return { channels: reply.channels as ServerChannel[], signedIn: reply.signedIn === true };
  },
  recording: async (vodId) => {
    const reply = await ask({ type: 'vodUnmute:serverRecording', vodId });
    return (reply?.audio as ServerAudio | null | undefined) ?? null;
  },
  answerOffer: (action) => {
    if (action === 'shown') serverSettings.offered = true;
    void ask({ type: 'vodUnmute:serverOffer', action });
  },
};

function applyServerSettings(settings: { vodServerAudioEnabled?: boolean; vodServerAudioOffered?: boolean } | undefined): void {
  if (!settings) return;
  const wasEnabled = serverSettings.enabled;
  if (typeof settings.vodServerAudioEnabled === 'boolean') serverSettings.enabled = settings.vodServerAudioEnabled;
  if (typeof settings.vodServerAudioOffered === 'boolean') serverSettings.offered = settings.vodServerAudioOffered;
  // Не по переходу false → true: своё «показано» эта вкладка уже записала локально, без рассылки.
  if (settings.vodServerAudioOffered === true) dismissServerOffer();
  if (serverSettings.enabled !== wasEnabled && vodUnmuteActive) restartVodSession();
}

function applyVodUnmute(enabled: boolean): void {
  vodUnmuteActive = enabled;
  if (!enabled) {
    stopVodUnmuteContent();
    return;
  }
  try {
    startVodUnmuteContent({ redirect: vodRedirect, server: vodServer });
  } catch (error) {
    console.warn('[Svaga+ vod-unmute]', 'start failed', error);
  }
}

function startSafely(start: () => void): void {
  try {
    start();
  } catch (error) {
    console.warn('[Svaga+]', `${start.name} failed`, error);
  }
}

function startDevtools(): void {
  startDevtoolsContent({ refreshCurrentChannel, inspectViewer });
}

// Правила подмены привязаны к вкладке и переживают перезагрузку. Их снимают до того, как плеер новой
// страницы начнёт качать сегменты, иначе ближний диапазон звучит дважды: из подменённого сегмента и из оверлея.
vodRedirect.clear();

// Хуки сокета регистрируются до того, как первая фича создаст сокет.
startSafely(startDevtools);
startSafely(startBannerStream);
startSafely(startChatNotices);
startSafely(startTributeBadgesContent);

getExtensionSettings()
  .then((settings) => {
    serverSettings = { enabled: settings.vodServerAudioEnabled, offered: settings.vodServerAudioOffered };
    maybeStartSocialRating(settings.socialRatingEnabled);
    applyVodUnmute(settings.vodUnmuteEnabled);
  })
  .catch(() => undefined);

browser.runtime.onMessage.addListener((message: unknown) => {
  if (!message || typeof message !== 'object') return undefined;
  if ((message as { type?: string }).type !== 'settings:changed') return undefined;
  const settings = (
    message as {
      settings?: { socialRatingEnabled?: boolean; vodUnmuteEnabled?: boolean; vodServerAudioEnabled?: boolean; vodServerAudioOffered?: boolean };
    }
  ).settings;
  if (settings?.socialRatingEnabled) maybeStartSocialRating(true);
  applyServerSettings(settings);
  if (typeof settings?.vodUnmuteEnabled === 'boolean') applyVodUnmute(settings.vodUnmuteEnabled);
  return undefined;
});
