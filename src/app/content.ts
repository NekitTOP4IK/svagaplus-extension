import browser from '../shared/browser';
import { getExtensionSettings } from '../shared/storage';
import { inspectViewer, refreshCurrentChannel, startTributeBadgesContent } from '../features/tribute-badges';
import { startSocialRatingContent } from '../features/social-rating';
import { startChatNotices } from '../features/banners';
import { startBannerStream } from '../features/banners/stream';
import { startVodUnmuteContent, stopVodUnmuteContent, type RedirectChannel } from '../features/vod-unmute';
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

function applyVodUnmute(enabled: boolean): void {
  if (!enabled) {
    stopVodUnmuteContent();
    return;
  }
  try {
    startVodUnmuteContent({ redirect: vodRedirect });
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
    maybeStartSocialRating(settings.socialRatingEnabled);
    applyVodUnmute(settings.vodUnmuteEnabled);
  })
  .catch(() => undefined);

browser.runtime.onMessage.addListener((message: unknown) => {
  if (!message || typeof message !== 'object') return undefined;
  if ((message as { type?: string }).type !== 'settings:changed') return undefined;
  const settings = (message as { settings?: { socialRatingEnabled?: boolean; vodUnmuteEnabled?: boolean } }).settings;
  if (settings?.socialRatingEnabled) maybeStartSocialRating(true);
  if (typeof settings?.vodUnmuteEnabled === 'boolean') applyVodUnmute(settings.vodUnmuteEnabled);
  return undefined;
});
