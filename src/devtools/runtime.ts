import { FRONTEND_URL } from '../shared/config';
import { RESTORED_MS, type BannerState, type ChatPlate } from '../features/banners/model';
import type { InstallTarget, UpdateNotice } from '../features/update-notice/model';
import { getViewerAccount } from '../shared/storage';
import { normalizeTwitchLogin } from '../shared/twitch';
import { installTargetOf, mergeLocalBanners, previewNotice, withRating, type DevOverrides, type RatingShape } from './model';
import { DEVTOOLS_KEY, readOverrides, writeOverrides } from './store';

const CONNECTION_PREVIEW_RETRY_MS = 10_000;

export function readDevOverrides(): Promise<DevOverrides> {
  return readOverrides();
}

export function devOverridesChanged(changes: Record<string, unknown>): boolean {
  return DEVTOOLS_KEY in changes;
}

export async function effectiveInstallTarget(real: InstallTarget): Promise<InstallTarget> {
  const { installTarget } = await readOverrides();
  return installTarget ? installTargetOf(installTarget) : real;
}

export function withLocalBanners(state: BannerState, o: DevOverrides): BannerState {
  return mergeLocalBanners(state, o);
}

export function previewPlate(o: DevOverrides, current: string, now: number): ChatPlate | null {
  const { connection } = o.preview;
  const restoredAt = o.preview.restoredAt ?? null;
  if (restoredAt !== null && now >= restoredAt) {
    if (now < restoredAt + RESTORED_MS) return { kind: 'restored', until: restoredAt + RESTORED_MS };
  } else if (restoredAt !== null) {
    return { kind: 'connection', retryAt: restoredAt };
  } else if (connection) {
    return { kind: 'connection', retryAt: now - (now % CONNECTION_PREVIEW_RETRY_MS) + CONNECTION_PREVIEW_RETRY_MS };
  }
  if (o.preview.update) return { kind: 'update', notice: previewNotice(o.preview.update, current, now, FRONTEND_URL) };
  return null;
}

export function previewPopupNotice(o: DevOverrides, current: string, now: number): UpdateNotice | null {
  return o.preview.update ? previewNotice(o.preview.update, current, now, FRONTEND_URL) : null;
}

/** Локальные баннеры закрываются в своём хранилище: записи «закрыл» серверных баннеров их id отбрасывают. */
export function dismissLocal(id: number): boolean {
  if (id >= 0) return false;
  readOverrides()
    .then((o) => writeOverrides({ localDismissed: [...new Set([...o.localDismissed, id])] }))
    .catch(() => undefined);
  return true;
}

export function clearPreview(kind: 'update' | 'connection'): void {
  readOverrides()
    .then((o) => writeOverrides({ preview: { ...o.preview, ...(kind === 'update' ? { update: null } : { connection: false, restoredAt: null }) } }))
    .catch(() => undefined);
}

/** Без логина берётся логин вошедшего зрителя: так попап получает свой рейтинг. */
export async function withRatingOverride<T extends RatingShape>(login: string | null, rating: T | null): Promise<T | null> {
  if (!rating) return rating;
  const [{ ratings }, account] = await Promise.all([readOverrides(), login ? null : getViewerAccount()]);
  const who = normalizeTwitchLogin(login ?? account?.twitchLogin ?? '');
  return who ? withRating(rating, ratings[who]) : rating;
}
