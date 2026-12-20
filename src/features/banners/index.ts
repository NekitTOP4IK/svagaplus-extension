import browser from '../../shared/browser';
import { FRONTEND_URL } from '../../shared/config';
import {
  clearPreview,
  devOverridesChanged,
  dismissLocal,
  previewPlate,
  readDevOverrides,
  withLocalBanners,
  type DevOverrides,
} from '../../devtools/seam';
import { getSharedSocket, type ConnectionState } from '../../shared/socket';
import {
  BANNER_DISMISSED_KEY,
  BANNER_STATE_KEY,
  UPDATE_STATE_KEY,
  getBannerState,
  getUpdateState,
  setBannerDismissed,
  setUpdateState,
} from '../../shared/storage';
import { deriveNotice, dismissNotice, EMPTY_UPDATE_STATE, type UpdateNotice, type UpdateState } from '../update-notice/model';
import { renderNotice } from '../update-notice/render';
import {
  EMPTY_BANNER_STATE,
  dismissBanner,
  maintenancePhase,
  pickChatPlate,
  RESTORED_MS,
  visibleBanners,
  type Banner,
  type BannerState,
  type ChatPlate,
} from './model';
import { enterPlate, leavePlate } from '../update-notice/motion';
import { morphToRestored, renderBanner, renderConnectionLost, renderConnectionRestored, retryLabel } from './render';

const CONNECTION_LOST_AFTER_FAILURES = 3;
const RECHECK_MS = 60_000;
const COUNTDOWN_MS = 1000;

interface Mounted {
  key: string;
  plate: HTMLElement;
  /** Ещё не вставлена ни разу: появление проигрывается при первой вставке, не при переносе в новый DOM Twitch. */
  fresh: boolean;
}

function bannerKey(banner: Banner, now: number): string {
  const { id, title, message, dismissible, maintenance } = banner;
  const times = maintenance ? `${maintenance.startsAt}-${maintenance.endsAt}:${maintenancePhase(maintenance, now)}` : '';
  return JSON.stringify([id, title, message, dismissible, times]);
}

function chatInput(): Element | null {
  return document.querySelector('.chat-input')
    ?? document.querySelector('[data-a-target="chat-input"]')?.closest('form')
    ?? null;
}

function dismissById(id: number): void {
  if (dismissLocal(id)) return;
  getBannerState()
    .then((state) => setBannerDismissed(dismissBanner(state, id).dismissed))
    .catch(() => undefined);
}

function secondsUntil(retryAt: number | null, now: number): number | null {
  return retryAt === null ? null : Math.max(0, Math.ceil((retryAt - now) / 1000));
}

function bannersChanged(changes: Record<string, unknown>): boolean {
  return BANNER_STATE_KEY in changes || BANNER_DISMISSED_KEY in changes;
}

/**
 * One plate above the chat input. Twitch rebuilds the chat column, so the plate
 * is re-attached on DOM changes; the connection state stays in this tab only.
 */
export function startChatNotices(): void {
  const manifestVersion = browser.runtime.getManifest().version;
  const socket = getSharedSocket();

  let banners: BannerState = EMPTY_BANNER_STATE;
  let updates: UpdateState = EMPTY_UPDATE_STATE;
  let overrides: DevOverrides | null = null;
  let connection: ConnectionState = socket?.state() ?? { connected: true, failedAttempts: 0, nextRetryAt: null };
  let connectionHidden = false;
  let restoredUntil: number | null = null;
  let mounted: Mounted | null = null;
  let countdown: number | null = null;
  let restoreTimer: number | null = null;
  let generation = 0;

  const dismissUpdate = (notice: UpdateNotice): void => {
    getUpdateState()
      .then((state) => setUpdateState(dismissNotice(state, notice, Date.now())))
      .catch(() => undefined);
  };

  const stopCountdown = (): void => {
    if (countdown === null) return;
    window.clearInterval(countdown);
    countdown = null;
  };

  const stopRestoreTimer = (): void => {
    if (restoreTimer === null) return;
    window.clearTimeout(restoreTimer);
    restoreTimer = null;
  };

  const dismissRestored = (preview: boolean): void => {
    if (preview) {
      clearPreview('connection');
      return;
    }
    restoredUntil = null;
    render();
  };

  const place = (): void => {
    if (!mounted || mounted.plate.isConnected) return;
    const input = chatInput();
    if (!input) return;
    input.before(mounted.plate);
    if (!mounted.fresh) return;
    mounted.fresh = false;
    enterPlate(mounted.plate);
  };

  const build = (plate: ChatPlate, now: number, preview: boolean): HTMLElement => {
    switch (plate.kind) {
      case 'update':
        return renderNotice(plate.notice, 'compact', () => (preview ? clearPreview('update') : dismissUpdate(plate.notice)));
      case 'banner':
        return renderBanner(plate.banner, 'compact', now, FRONTEND_URL, () => dismissById(plate.banner.id));
      case 'connection':
        return renderConnectionLost(secondsUntil(plate.retryAt, now), () => {
          if (preview) {
            clearPreview('connection');
            return;
          }
          connectionHidden = true;
          render();
        });
      case 'restored':
        return renderConnectionRestored(plate.until, now, () => dismissRestored(preview));
    }
  };

  const keyOf = (plate: ChatPlate, now: number): string => {
    switch (plate.kind) {
      case 'update':
        return `update:${plate.notice.tone}:${plate.notice.version}`;
      case 'banner':
        return `banner:${bannerKey(plate.banner, now)}`;
      case 'connection':
        return 'connection';
      case 'restored':
        return `restored:${plate.until}`;
    }
  };

  function render(): void {
    const now = Date.now();
    const lost = !connectionHidden && !connection.connected && connection.failedAttempts >= CONNECTION_LOST_AFTER_FAILURES;
    const version = overrides?.version ?? manifestVersion;
    const preview = overrides ? previewPlate(overrides, version, now) : null;
    const chosen = preview ?? pickChatPlate({
      update: deriveNotice(updates, version, now, FRONTEND_URL),
      connectionLost: lost,
      retryAt: connection.nextRetryAt,
      restoredUntil,
      banners: visibleBanners(overrides ? withLocalBanners(banners, overrides) : banners, 'chat', now),
      now,
    });

    const prefix = preview ? 'preview:' : '';
    stopRestoreTimer();
    if (chosen?.kind === 'restored') restoreTimer = window.setTimeout(render, chosen.until - now);

    if (!chosen) {
      if (mounted) leavePlate(mounted.plate);
      mounted = null;
      stopCountdown();
      return;
    }

    const key = prefix + keyOf(chosen, now);
    if (mounted?.key === key) {
      const label = mounted.plate.querySelector('.svp-notice__muted');
      if (label && chosen.kind === 'connection') label.textContent = retryLabel(secondsUntil(chosen.retryAt, now));
    } else if (chosen.kind === 'restored' && mounted?.key === `${prefix}connection`) {
      morphToRestored(mounted.plate, chosen.until, () => dismissRestored(preview !== null));
      mounted = { key, plate: mounted.plate, fresh: false };
    } else {
      if (mounted) leavePlate(mounted.plate);
      mounted = { key, plate: build(chosen, now, preview !== null), fresh: true };
    }
    place();

    const counting = chosen.kind === 'connection' && chosen.retryAt !== null;
    if (!counting) stopCountdown();
    else if (countdown === null) countdown = window.setInterval(render, COUNTDOWN_MS);
  }

  const refresh = (): void => {
    const mine = ++generation;
    Promise.all([getBannerState(), getUpdateState(), readDevOverrides()])
      .then(([bannerState, updateState, devOverrides]) => {
        if (mine !== generation) return;
        banners = bannerState;
        updates = updateState;
        overrides = devOverrides;
        render();
      })
      .catch(() => undefined);
  };

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (bannersChanged(changes) || UPDATE_STATE_KEY in changes || devOverridesChanged(changes))) refresh();
  });
  socket?.onState((next) => {
    if (next.connected && !connection.connected && mounted?.key === 'connection') restoredUntil = Date.now() + RESTORED_MS;
    if (!next.connected) restoredUntil = null;
    if (next.connected) connectionHidden = false;
    connection = next;
    render();
  });
  window.setInterval(refresh, RECHECK_MS);

  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(() => {
      scheduled = false;
      place();
    });
  }).observe(document.body, { childList: true, subtree: true });

  refresh();
}

export function startPopupBanners(container: HTMLElement): void {
  let shown = new Map<number, Omit<Mounted, 'fresh'>>();

  const render = (stored: BannerState, overrides: DevOverrides): void => {
    const state = withLocalBanners(stored, overrides);
    const now = Date.now();
    const next = new Map<number, Omit<Mounted, 'fresh'>>();
    const entering: HTMLElement[] = [];
    for (const banner of visibleBanners(state, 'popup', now)) {
      const key = bannerKey(banner, now);
      const old = shown.get(banner.id);
      if (old?.key === key) {
        next.set(banner.id, old);
        continue;
      }
      if (old) leavePlate(old.plate);
      const plate = renderBanner(banner, 'expanded', now, FRONTEND_URL, () => dismissById(banner.id));
      entering.push(plate);
      next.set(banner.id, { key, plate });
    }
    for (const [id, old] of shown) if (!next.has(id)) leavePlate(old.plate);

    let previous: HTMLElement | null = null;
    for (const { plate } of next.values()) {
      const slot: ChildNode | null = previous ? previous.nextSibling : container.firstChild;
      if (slot !== plate) container.insertBefore(plate, slot);
      previous = plate;
    }
    shown = next;
    for (const plate of entering) enterPlate(plate);
  };
  const refresh = (): void => {
    Promise.all([getBannerState(), readDevOverrides()])
      .then(([state, overrides]) => render(state, overrides))
      .catch(() => undefined);
  };
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (bannersChanged(changes) || devOverridesChanged(changes))) refresh();
  });
  refresh();
}
