import { normalizeTwitchLogin } from '../shared/twitch';
import { parseBannerState, type Banner, type BannerState } from '../features/banners/model';
import {
  deriveNotice,
  EMPTY_UPDATE_STATE,
  type InstallTarget,
  type NoticeTone,
  type UpdateNotice,
  type UpdateState,
} from '../features/update-notice/model';

export type InstallOverride = 'store' | 'zip' | 'firefox';

export interface DevPreview {
  update: NoticeTone | null;
  connection: boolean;
  /** До этой отметки показывается потеря, после неё на RESTORED_MS — «восстановлено». */
  restoredAt: number | null;
}

export interface RatingOverride {
  swag: number;
  social: number;
}

export interface DevOverrides {
  version: string | null;
  installTarget: InstallOverride | null;
  localBanners: Banner[];
  localDismissed: number[];
  preview: DevPreview;
  ratings: Record<string, RatingOverride>;
  vodOverlayOnly: boolean;
}

export const EMPTY_OVERRIDES: DevOverrides = {
  version: null,
  installTarget: null,
  localBanners: [],
  localDismissed: [],
  preview: { update: null, connection: false, restoredAt: null },
  ratings: {},
  vodOverlayOnly: false,
};

const INSTALL_OVERRIDES: InstallOverride[] = ['store', 'zip', 'firefox'];
const TONES: NoticeTone[] = ['update', 'warning', 'success'];
const VERSION_RE = /^\d+(\.\d+)*$/;

const PREVIEW_LABELS: Record<NoticeTone, string> = {
  update: 'обновление',
  warning: 'версия не поддерживается',
  success: 'обновление завершено',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION_RE.test(value);
}

function parseLocalBanners(value: unknown): Banner[] {
  if (!Array.isArray(value)) return [];
  const { snapshot } = parseBannerState({ snapshot: { revision: 'local', banners: value } });
  return (snapshot?.banners ?? []).filter((banner) => banner.id < 0);
}

function parseRatings(value: unknown): Record<string, RatingOverride> {
  const ratings: Record<string, RatingOverride> = {};
  if (!isRecord(value)) return ratings;
  for (const [rawLogin, entry] of Object.entries(value)) {
    const login = normalizeTwitchLogin(rawLogin);
    if (!login || !isRecord(entry)) continue;
    if (!Number.isSafeInteger(entry.swag) || !Number.isSafeInteger(entry.social)) continue;
    ratings[login] = { swag: entry.swag as number, social: entry.social as number };
  }
  return ratings;
}

export function parseOverrides(value: unknown): DevOverrides {
  if (!isRecord(value)) return { ...EMPTY_OVERRIDES };
  const preview = isRecord(value.preview) ? value.preview : {};
  return {
    version: isVersion(value.version) ? value.version : null,
    installTarget: INSTALL_OVERRIDES.includes(value.installTarget as InstallOverride)
      ? value.installTarget as InstallOverride
      : null,
    localBanners: parseLocalBanners(value.localBanners),
    localDismissed: Array.isArray(value.localDismissed)
      ? value.localDismissed.filter((id): id is number => Number.isInteger(id) && (id as number) < 0)
      : [],
    preview: {
      update: TONES.includes(preview.update as NoticeTone) ? preview.update as NoticeTone : null,
      connection: preview.connection === true,
      restoredAt: Number.isSafeInteger(preview.restoredAt) ? preview.restoredAt as number : null,
    },
    ratings: parseRatings(value.ratings),
    vodOverlayOnly: value.vodOverlayOnly === true,
  };
}

export function describeOverrides(o: DevOverrides): string[] {
  const lines: string[] = [];
  if (o.version) lines.push(`версия ${o.version}`);
  if (o.installTarget) lines.push(`установка: ${o.installTarget}`);
  if (o.localBanners.length) lines.push(`локальных баннеров: ${o.localBanners.length}`);
  if (o.preview.update) lines.push(`предпросмотр: ${PREVIEW_LABELS[o.preview.update]}`);
  if (o.preview.connection) lines.push('предпросмотр: соединение');
  for (const login of Object.keys(o.ratings)) lines.push(`рейтинг: ${login}`);
  if (o.vodOverlayOnly) lines.push('анмут VOD: только оверлей');
  return lines;
}

export function installTargetOf(o: InstallOverride): InstallTarget {
  return { firefox: o === 'firefox', storeInstall: o === 'store' };
}

function bumped(version: string): string {
  const parts = version.split('.').map((part) => Number.parseInt(part, 10) || 0);
  parts[parts.length - 1] += 1;
  return parts.join('.');
}

/** Плашка-предпросмотр строится настоящим deriveNotice, чтобы текст и кнопки совпадали с боевыми. */
export function previewNotice(tone: NoticeTone, current: string, now: number, siteUrl: string): UpdateNotice {
  const next = bumped(current);
  const state: UpdateState = { ...EMPTY_UPDATE_STATE, dismissed: {} };
  if (tone === 'update') state.release = { version: next, minVersion: null, url: null };
  if (tone === 'warning') state.release = { version: null, minVersion: next, url: null };
  if (tone === 'success') state.updatedTo = { version: current, at: now };
  return deriveNotice(state, current, now, siteUrl) as UpdateNotice;
}

export function mergeLocalBanners(state: BannerState, o: DevOverrides): BannerState {
  const local = o.localBanners.filter((banner) => !o.localDismissed.includes(banner.id));
  if (!local.length) return state;
  const snapshot = state.snapshot ?? { revision: 'local', banners: [] };
  return { ...state, snapshot: { ...snapshot, banners: [...snapshot.banners, ...local] } };
}

export type RatingShape = { score?: number; swag_score?: number; social_score?: number; isLowRating?: boolean };

export function withRating<T extends RatingShape>(rating: T | null, override: RatingOverride | undefined): T | null {
  if (!rating || !override) return rating;
  const next: T = { ...rating, score: override.swag, swag_score: override.swag, social_score: override.social };
  if ('isLowRating' in rating) next.isLowRating = override.swag < 0;
  return next;
}

export function nextLocalBannerId(o: DevOverrides): number {
  return Math.min(-1, ...o.localBanners.map((banner) => banner.id - 1));
}
