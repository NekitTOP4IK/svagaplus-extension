import { BACKEND_URL } from '../../shared/config';
import browser from '../../shared/browser';
import { noteJoinAck } from '../../devtools/seam';
import { getSharedSocket, type SharedSocket } from '../../shared/socket';
import { normalizeTwitchLogin } from '../../shared/twitch';
import { fetchBadgeCard, fetchChannelBadges, normalizeViewerBadges } from './api';
import { initBadgeCards } from './badge-card';
import { loginFromNameElement, normalizeLogin, updateDynamicStyles } from './dom';
import { processNativeMessage } from './native-chat';
import { processSevenTVMessage } from './seventv-chat';
import { USERCARD_SELECTOR, processUserCard } from './usercard';
import { clearBadgeRenderState, getBadgeRenderState, isTributeMessageHealthy } from './render-state';
import { ChannelStyleCache } from './channel-style-cache';
import type { Badge, FontPreset, ViewerConfig } from './types';

const LOG_PREFIX = '[Svaga+ badges]';
// Подробный лог глушится в проде: на людном канале это строка на каждый
// логин и на каждое попадание в кэш. Переключить вручную при отладке.
const DEBUG = false;
const TRIBUTE_NAME_SELECTORS = '.chat-author__display-name, .message-author__display-name, .chatter-name';

// Префикс в CSS-группе раскрывается только по первому селектору: `.a b, c`
// означает «.a b» и «c по всему документу», а не «.a b, .a c». Из-за этого
// логины собирались из карточек зрителей, закреплённого чата и mod view.
const CHAT_SCOPED_NAME_SELECTOR = TRIBUTE_NAME_SELECTORS
  .split(',')
  .map((sel) => `.chat-line__message ${sel.trim()}`)
  .join(', ');

interface CacheEntry {
  expiresAt: number;
  badges: Badge[];
  /**
   * Запись поставлена после сбоя запроса, а не после успешного ответа.
   * Отличает «не смогли узнать» от «бейджей действительно нет»: первое
   * не должно защёлкивать сообщение в состояние 'empty', из которого
   * shouldSkipBadgeRender больше его не выпускает.
   */
  negative?: boolean;
}

const channelStyles = new ChannelStyleCache();
const viewerBadgeCache: Record<string, CacheEntry> = {};
const viewerBadgeGenerations: Record<string, number> = {};
const viewerBadgeGenerationHolds: Record<string, number> = {};
const viewerBadgeInflight: Record<string, {
  promise: Promise<Badge[]>;
  resolve: (badges: Badge[]) => void;
  reject: (error: Error) => void;
}> = {};
const viewerBadgeBatchState: Record<string, { pending: Set<string>; timer: number | null; running: boolean }> = {};
const socialRatingListeners = new Set<(payload: { channel: string; login: string; score: number; swag_score?: number; social_score?: number }) => void>();
const badgeGrantListeners = new Set<(payload: { channel: string }) => void>();
const STARTUP_SCAN_DELAYS_MS = [0, 100, 300, 700, 1500, 3000];

let currentChannelName: string | null = null;
let realtimeSocket: SharedSocket | null = null;
let channelMode: SnapshotMode | null = null;
let channelSession = 0;
let joinGeneration = 0;
let joinedCurrentChannel = false;
let leftRoomOnThisConnection = false;
let awaitingJoinAck = true;
let joinAckTimer: number | null = null;
let styleRafPending = false;
let initialFetchSucceeded = false;
let channelRefreshTimer: number | null = null;
let badgeGrantsRefreshTimer: number | null = null;
let startupScanTimer: number | null = null;
let startupScanGeneration = 0;
let startupScanSeenLogins = new Set<string>();
let lastUrl = location.href;
let lastVisibilityRecoveryAt = 0;
let softReprocessGeneration = 0;
let hiddenFlushGeneration = 0;
const hiddenMessageQueue = new Set<HTMLElement>();
// Держать больше бессмысленно: flushHiddenMessageQueue всё равно выбрасывает
// всё, у чего !isConnected, а Twitch подрезает буфер чата примерно до 150 строк.
// Без кэпа Set удерживал тысячи detached-поддеревьев, пока вкладка в фоне.
const HIDDEN_QUEUE_MAX = 200;

/** Только для тестов. */
export function __getHiddenQueueSize(): number {
  return hiddenMessageQueue.size;
}

const VIEWER_BADGE_CACHE_TTL_MS = 10 * 60 * 1000;
const VIEWER_BADGE_FAIL_CACHE_TTL_MS = 30_000;
const VISIBILITY_RECOVERY_DEBOUNCE_MS = 5_000;
const REPROCESS_CHUNK_SIZE = 32;
// Предел, который принимает обработчик FETCH_CHANNEL_BADGES в app/background.
const VIEWER_BATCH_MAX = 100;
// channel_refresh и badge_grants_updated приходят всем зрителям канала
// одновременно; разброс не даёт им разом ударить по /badges.
const CHANNEL_REFRESH_JITTER_MS = 5_000;
// Backends that predate the join_channel ack may never call the callback.
const JOIN_ACK_TIMEOUT_MS = 2_000;
const SNAPSHOT_FORWARDED_BADGE_UPDATES = new Set(['user_update', 'channel_refresh', 'viewer_refresh']);

function scheduleDynamicStyles(): void {
  if (styleRafPending) return;
  styleRafPending = true;
  const run = () => {
    styleRafPending = false;
    updateDynamicStyles(
      channelStyles.usersFor(currentChannelName),
      channelStyles.fontPresetsFor(currentChannelName),
      BACKEND_URL,
    );
  };
  if (document.hidden) {
    setTimeout(run, 100);
  } else {
    requestAnimationFrame(run);
  }
}

function viewerBadgeKey(channelName: string, login: string): string {
  return `${normalizeLogin(channelName)}:${normalizeLogin(login)}`;
}

function getBatchState(channelName: string) {
  const key = normalizeLogin(channelName);
  viewerBadgeBatchState[key] ||= { pending: new Set<string>(), timer: null, running: false };
  return viewerBadgeBatchState[key];
}

const VIEWER_CACHE_SWEEP_THRESHOLD = 500;

/**
 * Удаляет просроченные записи. Раньше expiresAt только читался: запись жила
 * до смены канала или channel_refresh, поэтому за восьмичасовой стрим на
 * крупном канале кэш накапливал десятки тысяч уникальных чаттеров.
 *
 * Таймера нет намеренно — фоновая уборка в content-скрипте создаёт работу там,
 * где вкладка должна простаивать.
 */
function sweepViewerBadgeCache(now: number = Date.now()): number {
  let removed = 0;
  for (const key of Object.keys(viewerBadgeCache)) {
    if (viewerBadgeCache[key].expiresAt <= now) {
      delete viewerBadgeCache[key];
      removed++;
    }
  }
  return removed;
}

function cacheViewerBadges(channelName: string, login: string, badges: Badge[]): void {
  viewerBadgeCache[viewerBadgeKey(channelName, login)] = { expiresAt: Date.now() + VIEWER_BADGE_CACHE_TTL_MS, badges };
  if (DEBUG) console.debug(LOG_PREFIX, 'cached viewer badges', { channelName, login, count: badges.length });
  if (Object.keys(viewerBadgeCache).length > VIEWER_CACHE_SWEEP_THRESHOLD) {
    sweepViewerBadgeCache();
  }
}

/** Только для тестов. */
export function __resolveBadgesForLogin(channelName: string, login: string) {
  return resolveBadgesForLogin(channelName, login);
}

/** Только для тестов. */
export function __flushViewerBadgeBatchForTest(channelName: string): Promise<void> {
  return flushViewerBadgeBatch(channelName);
}

/** Только для тестов. */
export function __getViewerCacheSize(): number {
  return Object.keys(viewerBadgeCache).length;
}

/** Только для тестов. */
export function __getViewerGenerationSize(): number {
  return Object.keys(viewerBadgeGenerations).length;
}

/** Только для тестов. */
export function __sweepViewerBadgeCache(now?: number): number {
  return sweepViewerBadgeCache(now);
}

/** Только для тестов. */
export function __seedViewerBadgeCache(channel: string, login: string, expiresAt: number): void {
  viewerBadgeCache[viewerBadgeKey(channel, login)] = { expiresAt, badges: [] };
}

function cacheViewerStyle(
  channelName: string,
  login: string,
  viewer: Record<string, unknown> | null | undefined,
): void {
  channelStyles.replaceViewer(channelName, login, viewer);
  scheduleDynamicStyles();
}

function incrementViewerBadgeGeneration(channelName: string, login: string): void {
  const key = viewerBadgeKey(channelName, login);
  viewerBadgeGenerations[key] = (viewerBadgeGenerations[key] || 0) + 1;
}

function holdViewerBadgeGeneration(key: string): void {
  viewerBadgeGenerationHolds[key] = (viewerBadgeGenerationHolds[key] || 0) + 1;
}

function releaseViewerBadgeGeneration(key: string): void {
  const holds = (viewerBadgeGenerationHolds[key] || 0) - 1;
  if (holds > 0) viewerBadgeGenerationHolds[key] = holds;
  else delete viewerBadgeGenerationHolds[key];
  cleanupViewerBadgeGeneration(key);
}

function cleanupViewerBadgeGeneration(key: string): void {
  if (viewerBadgeGenerationHolds[key] || viewerBadgeInflight[key]) return;
  delete viewerBadgeGenerations[key];
}

function invalidateViewerBadgeCache(channelName: string, login?: string): void {
  const channelPrefix = `${normalizeLogin(channelName)}:`;
  if (!login) {
    const invalidatedKeys = new Set([
      ...Object.keys(viewerBadgeCache),
      ...Object.keys(viewerBadgeInflight),
      ...Array.from(getBatchState(channelName).pending, (pendingLogin) => viewerBadgeKey(channelName, pendingLogin)),
    ].filter((key) => key.startsWith(channelPrefix)));
    for (const key of invalidatedKeys) viewerBadgeGenerations[key] = (viewerBadgeGenerations[key] || 0) + 1;
    for (const key of Object.keys(viewerBadgeCache)) if (key.startsWith(channelPrefix)) delete viewerBadgeCache[key];
    for (const key of Object.keys(viewerBadgeInflight)) {
      if (key.startsWith(channelPrefix)) {
        viewerBadgeInflight[key]?.reject(new Error('cache invalidated'));
        delete viewerBadgeInflight[key];
      }
    }
    const state = viewerBadgeBatchState[normalizeLogin(channelName)];
    if (state) {
      state.pending.clear();
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      state.running = false;
    }
    for (const key of invalidatedKeys) cleanupViewerBadgeGeneration(key);
    return;
  }
  const key = viewerBadgeKey(channelName, login);
  incrementViewerBadgeGeneration(channelName, login);
  delete viewerBadgeCache[key];
  getBatchState(channelName).pending.delete(normalizeLogin(login));
  viewerBadgeInflight[key]?.reject(new Error('cache invalidated'));
  delete viewerBadgeInflight[key];
  cleanupViewerBadgeGeneration(key);
}

function invalidateViewerBadgeEverywhere(login: string): void {
  const normalizedLoginValue = normalizeLogin(login);
  if (!normalizedLoginValue) return;
  const suffix = `:${normalizedLoginValue}`;
  const keys = new Set([
    ...Object.keys(viewerBadgeCache),
    ...Object.keys(viewerBadgeInflight),
  ].filter((key) => key.endsWith(suffix)));
  for (const [channelName, state] of Object.entries(viewerBadgeBatchState)) {
    if (state.pending.has(normalizedLoginValue)) keys.add(viewerBadgeKey(channelName, normalizedLoginValue));
    state.pending.delete(normalizedLoginValue);
  }
  for (const key of keys) {
    viewerBadgeGenerations[key] = (viewerBadgeGenerations[key] || 0) + 1;
    delete viewerBadgeCache[key];
    viewerBadgeInflight[key]?.reject(new Error('cache invalidated'));
    delete viewerBadgeInflight[key];
    cleanupViewerBadgeGeneration(key);
  }
}

async function flushViewerBadgeBatch(channelName: string): Promise<void> {
  const state = getBatchState(channelName);
  if (state.running || state.pending.size === 0 || !channelName) return;

  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
  state.running = true;
  const allLogins = Array.from(state.pending);
  state.pending.clear();

  try {
    // Бэкграунд отклоняет батчи больше VIEWER_BATCH_MAX как bad_request,
    // а обработчик ошибки ниже пишет каждому логину пустой негативный кэш.
    // Набрать 100+ в одном окне дебаунса можно при одномоментной
    // переобработке всего буфера чата с холодным кэшем: channel_refresh
    // или возврат из фоновой вкладки на людном канале.
    for (let i = 0; i < allLogins.length; i += VIEWER_BATCH_MAX) {
      await flushOneViewerBadgeChunk(channelName, allLogins.slice(i, i + VIEWER_BATCH_MAX));
    }
  } finally {
    state.running = false;
    if (state.pending.size > 0 && !state.timer) {
      const delay = document.hidden ? 300 : 80;
      state.timer = window.setTimeout(() => void flushViewerBadgeBatch(channelName), delay);
    }
  }
}

async function flushOneViewerBadgeChunk(channelName: string, logins: string[]): Promise<void> {
  if (DEBUG) console.debug(LOG_PREFIX, 'flush batch', { channelName, count: logins.length });
  const generations = Object.fromEntries(
    logins.map((login) => {
      const key = viewerBadgeKey(channelName, login);
      holdViewerBadgeGeneration(key);
      return [key, viewerBadgeGenerations[key] || 0];
    }),
  );

  try {
    const payload = await fetchChannelBadges(channelName, logins);
    if (!payload) throw new Error('FETCH_CHANNEL_BADGES failed');
    const wholeBatchIsCurrent = logins.every((login) => {
      const key = viewerBadgeKey(channelName, login);
      return (viewerBadgeGenerations[key] || 0) === generations[key];
    });
    // font_presets is shared by the whole compact response. If even one viewer
    // became stale, applying the shared map could overwrite a newer realtime
    // preset for that viewer; current viewers can still accept their own data.
    if (wholeBatchIsCurrent && payload.font_presets) channelStyles.assignFontPresets(channelName, payload.font_presets);
    for (const login of logins) {
      const key = viewerBadgeKey(channelName, login);
      if ((viewerBadgeGenerations[key] || 0) !== generations[key]) continue;
      const viewer = payload.viewers?.[login] || payload.viewers?.[normalizeLogin(login)] || null;
      const badges = normalizeViewerBadges(payload, login);
      cacheViewerStyle(channelName, login, viewer as Record<string, unknown> | null);
      cacheViewerBadges(channelName, login, badges);
      viewerBadgeInflight[key]?.resolve(badges);
      delete viewerBadgeInflight[key];
    }
  } catch {
    console.warn(LOG_PREFIX, 'batch fetch failed', { channelName, count: logins.length });
    for (const login of logins) {
      const key = viewerBadgeKey(channelName, login);
      if ((viewerBadgeGenerations[key] || 0) !== generations[key]) continue;
      // Негативная запись подавляет повторные запросы на 30 секунд, но помечена
      // как negative: сбой не выдаётся за подтверждённое отсутствие бейджей.
      viewerBadgeCache[key] = {
        expiresAt: Date.now() + VIEWER_BADGE_FAIL_CACHE_TTL_MS,
        badges: [],
        negative: true,
      };
      // Отклоняем, а не резолвим пустым массивом: рендер уйдёт в 'failed'
      // и будет переобработан, вместо того чтобы навсегда застрять в 'empty'.
      viewerBadgeInflight[key]?.reject(new Error('badges unavailable'));
      delete viewerBadgeInflight[key];
    }
  } finally {
    for (const login of logins) releaseViewerBadgeGeneration(viewerBadgeKey(channelName, login));
  }
}

function resolveBadgesForLogin(channelName: string | null, login: string, force = false): Promise<Badge[]> {
  const normalizedChannel = normalizeLogin(channelName);
  // Один не-логин в пачке валит её целиком, вместе с бейджами соседей.
  const normalizedLoginValue = normalizeTwitchLogin(login);
  if (!normalizedChannel || !normalizedLoginValue) return Promise.resolve([]);

  const key = viewerBadgeKey(normalizedChannel, normalizedLoginValue);
  const cached = viewerBadgeCache[key];
  if (cached && cached.expiresAt > Date.now() && !force) {
    // Негативная запись гасит повторные запросы, но не притворяется ответом:
    // иначе сбой сети на долю секунды хоронил бы бейджи сообщения навсегда.
    if (cached.negative) return Promise.reject(new Error('badges unavailable'));
    if (DEBUG) console.debug(LOG_PREFIX, 'cache hit', { channel: normalizedChannel, login: normalizedLoginValue, count: cached.badges.length });
    return Promise.resolve(cached.badges);
  }
  // Просроченную запись удаляем, а не оставляем лежать до смены канала.
  if (force || cached) {
    delete viewerBadgeCache[key];
  }

  const inflight = viewerBadgeInflight[key];
  if (inflight) return inflight.promise;

  let resolve!: (badges: Badge[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Badge[]>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  viewerBadgeInflight[key] = { promise, resolve, reject };
  const state = getBatchState(normalizedChannel);
  state.pending.add(normalizedLoginValue);
  if (DEBUG) console.debug(LOG_PREFIX, 'queue viewer', { channel: normalizedChannel, login: normalizedLoginValue, pending: state.pending.size });
  if (!state.running && !state.timer) {
    const delay = document.hidden ? 300 : 80;
    state.timer = window.setTimeout(() => void flushViewerBadgeBatch(normalizedChannel), delay);
  }
  return promise;
}

const tributeContext = {
  getCurrentChannel: () => currentChannelName,
  getCachedUser: (login: string) => channelStyles.usersFor(currentChannelName)[normalizeLogin(login)],
  resolveBadgesForLogin,
};

export function collectVisibleLogins(): string[] {
  const logins = new Set<string>();
  document.querySelectorAll(`${CHAT_SCOPED_NAME_SELECTOR}, .seventv-user-message .seventv-chat-user-username`).forEach((el) => {
    const login = loginFromNameElement(el);
    if (login) logins.add(login);
  });
  return Array.from(logins);
}

async function fetchBadges(channelName: string, logins = collectVisibleLogins(), forceRefresh = false): Promise<void> {
  const pending = logins.filter((login) => {
    if (forceRefresh) return true;
    const cached = viewerBadgeCache[viewerBadgeKey(channelName, login)];
    return !cached || cached.expiresAt <= Date.now();
  });
  if (forceRefresh) {
    for (const login of pending) {
      invalidateViewerBadgeCache(channelName, login);
      browser.runtime.sendMessage({ type: 'INVALIDATE_TRIBUTE_BADGE_CACHE', login }).catch(() => {});
    }
  }
  try {
    await Promise.all(pending.map((login) => resolveBadgesForLogin(channelName, login, forceRefresh)));
  } catch {
    console.warn(LOG_PREFIX, 'fetchBadges batch rejected', { channelName, logins: pending });
  }
  if (normalizeLogin(channelName) === currentChannelName) initialFetchSucceeded = true;
}

function softReprocessVisibleChat(): void {
  const generation = ++softReprocessGeneration;
  const messages: HTMLElement[] = [
    ...Array.from(document.querySelectorAll<HTMLElement>('.seventv-message, .seventv-user-message')),
    ...Array.from(document.querySelectorAll<HTMLElement>('.chat-line__message')),
  ];

  let index = 0;
  const pump = () => {
    if (generation !== softReprocessGeneration || document.hidden) return;
    const end = Math.min(index + REPROCESS_CHUNK_SIZE, messages.length);
    for (; index < end; index++) {
      const el = messages[index];
      if (!el.isConnected) continue;

      if (getBadgeRenderState(el) === 'empty') {
        const login = el.dataset.tcbUserLogin;
        if (login && currentChannelName) {
          const cached = viewerBadgeCache[viewerBadgeKey(currentChannelName, login)];
          if (!(cached && cached.badges.length > 0 && cached.expiresAt > Date.now())) {
            continue;
          }
        } else {
          continue;
        }
      } else if (isTributeMessageHealthy(el)) {
        continue;
      }

      clearBadgeRenderState(el);
      if (el.classList.contains('chat-line__message')) {
        processNativeMessage(el, tributeContext);
      } else {
        processSevenTVMessage(el, tributeContext);
      }
    }
    if (index < messages.length) {
      requestAnimationFrame(pump);
    }
  };
  requestAnimationFrame(pump);
}

export function enqueueOrProcessMessage(el: HTMLElement, kind: 'native' | 'seventv'): void {
  if (document.hidden) {
    if (hiddenMessageQueue.size >= HIDDEN_QUEUE_MAX) {
      // Set сохраняет порядок вставки, поэтому первый ключ — самый старый.
      const oldest = hiddenMessageQueue.values().next().value;
      if (oldest) hiddenMessageQueue.delete(oldest);
    }
    hiddenMessageQueue.add(el);
    return;
  }
  if (kind === 'native') processNativeMessage(el, tributeContext);
  else processSevenTVMessage(el, tributeContext);
}

function flushHiddenMessageQueue(): void {
  const items = Array.from(hiddenMessageQueue);
  hiddenMessageQueue.clear();
  const toProcess: HTMLElement[] = [];
  for (const el of items) {
    if (!el.isConnected) continue;
    if (isTributeMessageHealthy(el)) continue;
    clearBadgeRenderState(el);
    toProcess.push(el);
  }
  if (toProcess.length === 0) return;

  const generation = ++hiddenFlushGeneration;
  let index = 0;
  const pump = () => {
    if (generation !== hiddenFlushGeneration || document.hidden) return;
    const end = Math.min(index + REPROCESS_CHUNK_SIZE, toProcess.length);
    for (; index < end; index++) {
      const el = toProcess[index];
      if (!el.isConnected) continue;
      if (el.classList.contains('chat-line__message')) processNativeMessage(el, tributeContext);
      else processSevenTVMessage(el, tributeContext);
    }
    if (index < toProcess.length) {
      requestAnimationFrame(pump);
    }
  };
  requestAnimationFrame(pump);
}

function onVisibilityRecover(): void {
  if (!currentChannelName || document.hidden) return;

  flushHiddenMessageQueue();

  const now = Date.now();
  if (now - lastVisibilityRecoveryAt < VISIBILITY_RECOVERY_DEBOUNCE_MS) return;
  lastVisibilityRecoveryAt = now;

  softReprocessVisibleChat();

  const channelName = currentChannelName;
  const logins = collectVisibleLogins();
  const missingOrStale = logins.filter((login) => {
    const cached = viewerBadgeCache[viewerBadgeKey(channelName, login)];
    return !cached || cached.expiresAt <= Date.now();
  });
  if (missingOrStale.length > 0) {
    void fetchBadges(channelName, missingOrStale, false);
  }
}

function stopStartupScan(): void {
  startupScanGeneration += 1;
  startupScanSeenLogins = new Set();
  if (startupScanTimer) clearTimeout(startupScanTimer);
  startupScanTimer = null;
}

function startStartupScan(channelName: string, forceRefresh = false): void {
  stopStartupScan();
  const generation = startupScanGeneration;
  let index = 0;

  const scan = () => {
    startupScanTimer = null;
    if (generation !== startupScanGeneration || normalizeLogin(channelName) !== currentChannelName) return;

    softReprocessVisibleChat();

    const logins = collectVisibleLogins();
    const newLogins = logins.filter((login) => !startupScanSeenLogins.has(login));
    for (const login of newLogins) startupScanSeenLogins.add(login);

    if (newLogins.length > 0) void fetchBadges(channelName, newLogins, forceRefresh);

    index += 1;
    if (index >= STARTUP_SCAN_DELAYS_MS.length) return;
    startupScanTimer = window.setTimeout(scan, STARTUP_SCAN_DELAYS_MS[index]);
  };

  startupScanTimer = window.setTimeout(scan, STARTUP_SCAN_DELAYS_MS[index]);
}

function resetChannelState(clearCache = true): void {
  if (channelRefreshTimer) clearTimeout(channelRefreshTimer);
  channelRefreshTimer = null;
  if (badgeGrantsRefreshTimer) clearTimeout(badgeGrantsRefreshTimer);
  badgeGrantsRefreshTimer = null;
  stopStartupScan();
  initialFetchSucceeded = false;
  leaveRealtimeChannel();
  if (clearCache && currentChannelName) invalidateViewerBadgeCache(currentChannelName);
  hiddenMessageQueue.clear();
  softReprocessGeneration += 1;
  hiddenFlushGeneration += 1;
}

type SnapshotMode = 'snapshot' | 'unknown' | 'legacy';

async function openChannelSnapshot(channelName: string): Promise<SnapshotMode> {
  try {
    const response = await browser.runtime.sendMessage({ type: 'SNAPSHOT_OPEN', channelLogin: channelName }) as { mode?: unknown } | null;
    return response?.mode === 'snapshot' || response?.mode === 'unknown' ? response.mode : 'legacy';
  } catch {
    return 'legacy';
  }
}

function forwardJoinAck(channelName: string, ack: unknown, reconnect: boolean): void {
  noteJoinAck(channelName, ack, reconnect);
  if (!ack || typeof ack !== 'object') return;
  const { rev, global_rev } = ack as { rev?: unknown; global_rev?: unknown };
  if (typeof rev !== 'number' || typeof global_rev !== 'number') return;
  browser.runtime.sendMessage({ type: 'SNAPSHOT_SYNC', channelLogin: channelName, rev, global_rev, reconnect }).catch(() => {});
}

function forwardSnapshotEvent(channelName: string, msg: { type?: unknown; rev?: unknown; global_rev?: unknown; data?: unknown }): void {
  const event: Record<string, unknown> = { type: msg.type };
  if (typeof msg.rev === 'number') event.rev = msg.rev;
  if (typeof msg.global_rev === 'number') event.global_rev = msg.global_rev;
  if (msg.data && typeof msg.data === 'object') event.data = msg.data;
  browser.runtime.sendMessage({ type: 'SNAPSHOT_EVENT', channelLogin: channelName, event }).catch(() => {});
}

function isCurrentJoin(generation: number, channelName: string): boolean {
  return generation === joinGeneration && channelName === currentChannelName;
}

function ackMatchesChannel(ack: unknown, channelName: string): boolean {
  if (!ack || typeof ack !== 'object') return true;
  const { channel } = ack as { channel?: unknown };
  return typeof channel !== 'string' || normalizeLogin(channel) === channelName;
}

function joinChannel(socket: SharedSocket, channelName: string): void {
  const reconnect = joinedCurrentChannel;
  const shouldFetch = reconnect || !initialFetchSucceeded;
  joinedCurrentChannel = true;
  awaitingJoinAck = leftRoomOnThisConnection;
  const generation = ++joinGeneration;
  if (joinAckTimer) clearTimeout(joinAckTimer);
  // The fetch waits for the ack so a revision mismatch reaches the background
  // before it answers from a snapshot that missed events while disconnected.
  let settled = false;
  const afterJoin = () => {
    if (settled || !isCurrentJoin(generation, channelName)) return;
    settled = true;
    if (joinAckTimer) clearTimeout(joinAckTimer);
    joinAckTimer = null;
    awaitingJoinAck = false;
    if (shouldFetch) void fetchBadges(channelName);
  };
  joinAckTimer = window.setTimeout(afterJoin, JOIN_ACK_TIMEOUT_MS);
  socket.emit('join_channel', { channel_name: channelName }, (ack?: unknown) => {
    if (!isCurrentJoin(generation, channelName) || !ackMatchesChannel(ack, channelName)) return;
    forwardJoinAck(channelName, ack, reconnect);
    afterJoin();
  });
}

function leaveRealtimeChannel(): void {
  if (joinedCurrentChannel && currentChannelName && realtimeSocket?.state().connected) {
    realtimeSocket.emit('leave_channel', { channel_name: currentChannelName });
    leftRoomOnThisConnection = true;
  }
  channelSession += 1;
  joinGeneration += 1;
  if (joinAckTimer) clearTimeout(joinAckTimer);
  joinAckTimer = null;
  channelMode = null;
  joinedCurrentChannel = false;
  awaitingJoinAck = true;
}

function initSocket(channelName: string): void {
  const socket = bindSharedSocket();
  if (!socket) return;
  const session = channelSession;
  void openChannelSnapshot(channelName).then((mode) => {
    if (session !== channelSession || channelName !== currentChannelName) return;
    channelMode = mode;
    if (mode === 'unknown') {
      console.info(LOG_PREFIX, 'channel unknown to backend, join skipped', { channelName });
      return;
    }
    if (socket.state().connected) joinChannel(socket, channelName);
  });
}

function bindSharedSocket(): SharedSocket | null {
  if (realtimeSocket) return realtimeSocket;
  const socket = getSharedSocket();
  if (!socket) return null;
  realtimeSocket = socket;

  socket.onConnect(() => {
    leftRoomOnThisConnection = false;
    const channelName = currentChannelName;
    console.info(LOG_PREFIX, 'socket connected', { channelName, mode: channelMode });
    if (channelName && (channelMode === 'snapshot' || channelMode === 'legacy')) joinChannel(socket, channelName);
  });

  socket.on('hello', (msg) => {
    console.info(LOG_PREFIX, 'server hello', msg);
  });

  socket.on('joined_channel', (msg) => {
    console.info(LOG_PREFIX, 'joined channel ack', msg);
  });

  socket.on('badge_update', handleBadgeUpdate);
  socket.on('social_rating_update', handleSocialRatingUpdate);
  socket.on('badge_grants_updated', handleBadgeGrantsUpdated);
  return socket;
}

function handleBadgeUpdate(msg: any): void {
  const channelName = currentChannelName;
  // badge_update carries no channel, so after a leave on this connection it may
  // still come from the room just left until the new join is acked; socket.io
  // delivers those before the ack. A fresh connection has no old room.
  if (!msg || !channelName || awaitingJoinAck) return;
  if (DEBUG) console.debug(LOG_PREFIX, 'badge_update raw', msg);
  if (SNAPSHOT_FORWARDED_BADGE_UPDATES.has(msg.type)) forwardSnapshotEvent(channelName, msg);
  if (msg.type === 'channel_refresh') {
    console.info(LOG_PREFIX, 'channel refresh', { channelName });
    channelStyles.clearChannel(channelName);
    scheduleDynamicStyles();
    invalidateViewerBadgeCache(channelName);
    browser.runtime.sendMessage({ type: 'INVALIDATE_TRIBUTE_BADGE_CACHE', channelLogin: channelName }).catch(() => {});
    if (channelRefreshTimer) return;
    channelRefreshTimer = window.setTimeout(() => {
      channelRefreshTimer = null;
      void fetchBadges(channelName);
    }, Math.random() * CHANNEL_REFRESH_JITTER_MS);
    return;
  }
  if (msg.type === 'viewer_refresh') {
    const login = normalizeLogin(msg.data?.viewer);
    if (!login) return;
    console.info(LOG_PREFIX, 'viewer refresh', { channelName, login });
    channelStyles.clearViewerEverywhere(login);
    scheduleDynamicStyles();
    invalidateViewerBadgeEverywhere(login);
    browser.runtime.sendMessage({ type: 'INVALIDATE_TRIBUTE_BADGE_CACHE', login }).catch(() => {});
    refreshUserInChat(login);
    return;
  }
  if (msg.type !== 'user_update' || !msg.data?.twitch_username) return;

  const login = normalizeLogin(msg.data.twitch_username);
  if (DEBUG) console.debug(LOG_PREFIX, 'user update', {
    channelName,
    login,
    badgeIds: Array.isArray(msg.data.badge_ids) ? msg.data.badge_ids.length : 0,
    tra: Array.isArray(msg.data.tra_badges) ? msg.data.tra_badges.length : 0,
    collectible: Array.isArray(msg.data.collectible_badges) ? msg.data.collectible_badges.length : 0,
    tsr: Array.isArray(msg.data.tsr_badges) ? msg.data.tsr_badges.length : 0,
  });
  const key = viewerBadgeKey(channelName, login);
  incrementViewerBadgeGeneration(channelName, login);
  getBatchState(channelName).pending.delete(login);
  if (msg.data.font_presets) channelStyles.assignFontPresets(channelName, msg.data.font_presets);
  cacheViewerStyle(channelName, login, msg.data);
  if (Array.isArray(msg.data.badge_ids) && msg.data.badges && typeof msg.data.badges === 'object') {
    const badges = normalizeViewerBadges({
      badges: msg.data.badges,
      viewers: {
        [login]: msg.data,
      },
    }, login);
    cacheViewerBadges(channelName, login, badges);
    viewerBadgeInflight[key]?.resolve(badges);
    delete viewerBadgeInflight[key];
    cleanupViewerBadgeGeneration(key);
    browser.runtime.sendMessage({
      type: 'UPSERT_TRIBUTE_BADGE_CACHE',
      channelLogin: channelName,
      login,
      viewer: msg.data,
      badges: msg.data.badges,
      font_presets: msg.data.font_presets,
    }).catch(() => {});
  } else if (Array.isArray(msg.data.tra_badges) || Array.isArray(msg.data.tsr_badges)) {
    const badges = normalizeViewerBadges(msg.data);
    cacheViewerBadges(channelName, login, badges);
    viewerBadgeInflight[key]?.resolve(badges);
    delete viewerBadgeInflight[key];
    cleanupViewerBadgeGeneration(key);
    browser.runtime.sendMessage({
      type: 'INVALIDATE_TRIBUTE_BADGE_CACHE',
      channelLogin: channelName,
      login,
    }).catch(() => {});
  } else {
    invalidateViewerBadgeCache(channelName, login);
    browser.runtime.sendMessage({ type: 'INVALIDATE_TRIBUTE_BADGE_CACHE', channelLogin: channelName, login }).catch(() => {});
  }
  refreshUserInChat(login);
}

function handleSocialRatingUpdate(msg: any): void {
  if (DEBUG) console.debug(LOG_PREFIX, 'social_rating_update raw', msg);
  if (!currentChannelName) return;
  if (!msg || typeof msg.channel !== 'string' || typeof msg.login !== 'string') return;
  const score = typeof msg.swag_score === 'number' ? msg.swag_score : msg.score;
  if (typeof score !== 'number' || !Number.isFinite(score)) return;
  for (const listener of socialRatingListeners) listener({
    channel: normalizeLogin(msg.channel),
    login: normalizeLogin(msg.login),
    score,
    swag_score: typeof msg.swag_score === 'number' ? msg.swag_score : score,
    social_score: typeof msg.social_score === 'number' ? msg.social_score : 0,
  });
}

function handleBadgeGrantsUpdated(msg: any): void {
  if (DEBUG) console.debug(LOG_PREFIX, 'badge_grants_updated raw', msg);
  const channelName = currentChannelName;
  if (!msg || typeof msg.channel !== 'string' || !channelName || !joinedCurrentChannel) return;
  const channel = normalizeLogin(msg.channel);
  if (channel !== normalizeLogin(channelName)) return;
  forwardSnapshotEvent(channelName, { type: 'badge_grants_updated', rev: msg.rev });
  // Сброс сразу, а не после разброса: события из соседних вкладок того же
  // канала совпадают по времени, и поздняя инвалидация из другой вкладки
  // иначе обесценивала бы уже летящий запрос.
  invalidateViewerBadgeCache(channelName);
  browser.runtime.sendMessage({ type: 'INVALIDATE_TRIBUTE_BADGE_CACHE', channelLogin: channelName }).catch(() => {});
  if (badgeGrantsRefreshTimer) return;
  badgeGrantsRefreshTimer = window.setTimeout(async () => {
    badgeGrantsRefreshTimer = null;
    if (normalizeLogin(channelName) !== currentChannelName) return;
    const logins = collectVisibleLogins();
    await fetchBadges(channelName, logins);
    for (const login of logins) refreshUserInChat(login);
    for (const listener of badgeGrantListeners) listener({ channel });
  }, Math.random() * CHANNEL_REFRESH_JITTER_MS);
}

function extractChannelName(): string | null {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  if (window.location.hostname === 'dashboard.twitch.tv') {
    let idx = 0;
    if (parts[idx]?.toLowerCase() === 'popout') idx++;
    return parts[idx] === 'u' && parts[idx + 1] ? normalizeLogin(parts[idx + 1]) : null;
  }
  const excluded = new Set(['directory', 'messages', 'videos', 'settings', 'subscriptions', 'drops', 'wallet', 'inventory', 'auth', 'authorize', 'oauth', 'login', 'signup', 'passport', 'embed', 'bits', 'turbo', 'prime', 'store', 'payments', 'checkout', 'search', 'following', 'friends', 'notifications', 'support', 'jobs', 'about', 'p', 'help', 'downloads', 'broadcast']);
  const first = normalizeLogin(parts[0]);
  if (first === 'moderator' || first === 'popout') {
    let idx = 1;
    if (parts[idx]?.toLowerCase() === 'u' || parts[idx]?.toLowerCase() === 'moderator') idx++;
    return parts[idx] ? normalizeLogin(parts[idx]) : null;
  }
  return excluded.has(first) ? null : first;
}

function getTwitchLogin(): string | null {
  const cookieMatch = document.cookie.match(/(?:^|;\s*)login=([^;]*)/);
  if (cookieMatch?.[1]) return decodeURIComponent(cookieMatch[1]);
  try {
    for (const key of ['login', 'twilight-user', 'twitch-user']) {
      const value = localStorage.getItem(key);
      if (!value) continue;
      try {
        const parsed = JSON.parse(value);
        const found = parsed?.login || parsed?.user?.login || parsed?.data?.login;
        if (found) return String(found);
      } catch {
        if (/^[a-z0-9_]{3,25}$/i.test(value)) return value.toLowerCase();
      }
    }
  } catch {}
  return null;
}

const pendingRefreshLogins = new Set<string>();
let refreshRafPending = false;

/**
 * Ставит логин в очередь на перерисовку.
 *
 * Раньше каждый вызов делал четыре полных обхода документа, причём
 * `.chat-line__message` опрашивался дважды, а вызывался он прямо из
 * обработчика `user_update` без коалесцирования: пачка из 30 событий давала
 * порядка 22 500 DOM-операций подряд в главном потоке. Соседний
 * scheduleDynamicStyles при этом уже был корректно завёрнут в rAF.
 *
 * Теперь — два обхода за кадр независимо от числа событий. Цена: обновление
 * откладывается максимум на кадр и сливается с соседними. Единственный
 * вызывающий (обработчик badge_update) результата не ждёт.
 */
export function refreshUserInChat(username: string): void {
  const normalized = normalizeLogin(username);
  if (!normalized) return;
  pendingRefreshLogins.add(normalized);
  if (refreshRafPending) return;
  refreshRafPending = true;
  const run = () => {
    refreshRafPending = false;
    flushRefreshQueue();
  };
  if (document.hidden) setTimeout(run, 100);
  else requestAnimationFrame(run);
}

/**
 * Логин элемента. render-state уже пишет dataset.tcbUserLogin, поэтому в
 * типичном случае разбирать разметку не нужно. Фолбэк оставлен для сообщений,
 * которые мы ещё не размечали, — случай «первый бейдж у пользователя»,
 * ради которого в прежней версии существовали два дополнительных прохода.
 */
function loginOfElement(el: HTMLElement, nameSelector: string): string {
  const known = el.dataset.tcbUserLogin;
  if (known) return normalizeLogin(known);
  const nameEl = el.querySelector<HTMLElement>(nameSelector);
  return nameEl ? loginFromNameElement(nameEl) : '';
}

function flushRefreshQueue(): void {
  if (pendingRefreshLogins.size === 0) return;
  const logins = new Set(pendingRefreshLogins);
  pendingRefreshLogins.clear();

  document.querySelectorAll<HTMLElement>('.chat-line__message').forEach((el) => {
    if (!logins.has(loginOfElement(el, TRIBUTE_NAME_SELECTORS))) return;
    clearBadgeRenderState(el);
    processNativeMessage(el, tributeContext);
  });

  document.querySelectorAll<HTMLElement>('.seventv-user-message, .seventv-message').forEach((el) => {
    if (!logins.has(loginOfElement(el, '.seventv-chat-user-username'))) return;
    clearBadgeRenderState(el);
    processSevenTVMessage(el, tributeContext);
  });
}

/** Только для тестов. */
export function __flushRefreshQueueForTest(): void {
  flushRefreshQueue();
}

function processAddedNode(node: Node): void {
  if (!(node instanceof Element)) return;
  if (node.classList.contains('seventv-message') || node.classList.contains('seventv-user-message')) {
    enqueueOrProcessMessage(node as HTMLElement, 'seventv');
  }
  if (node.classList.contains('chat-line__message')) {
    enqueueOrProcessMessage(node as HTMLElement, 'native');
  }
  if (node.matches(USERCARD_SELECTOR)) {
    processUserCard(node, tributeContext);
  } else {
    // Нативная карточка вставляется пустой оболочкой, имя и «Значки» монтируются внутрь позже.
    const card = node.closest<HTMLElement>(USERCARD_SELECTOR);
    if (card && !isOwnCardBadgeNode(node)) scheduleCardReprocess(card);
  }

  node.querySelectorAll('.seventv-message, .seventv-user-message').forEach((el) => {
    enqueueOrProcessMessage(el as HTMLElement, 'seventv');
  });
  node.querySelectorAll('.chat-line__message').forEach((el) => {
    enqueueOrProcessMessage(el as HTMLElement, 'native');
  });
  node.querySelectorAll(USERCARD_SELECTOR).forEach((el) => {
    processUserCard(el, tributeContext);
  });
}

function isOwnCardBadgeNode(node: Element): boolean {
  return node.classList.contains('tcb-card-badge') || node.classList.contains('tcb-badge-list') || node.classList.contains('tcb-badge-img');
}

const cardReprocessQueue = new Set<HTMLElement>();
let cardReprocessTimer: number | null = null;

function scheduleCardReprocess(card: HTMLElement): void {
  cardReprocessQueue.add(card);
  if (cardReprocessTimer !== null) return;
  cardReprocessTimer = window.setTimeout(() => {
    cardReprocessTimer = null;
    const cards = Array.from(cardReprocessQueue);
    cardReprocessQueue.clear();
    for (const item of cards) {
      if (item.isConnected) processUserCard(item, tributeContext);
    }
  }, 50);
}

const repairQueue = new Set<HTMLElement>();
let repairRaf: number | null = null;

function scheduleMessageRepair(message: HTMLElement): void {
  repairQueue.add(message);
  if (repairRaf !== null) return;

  const runner = () => {
    repairRaf = null;
    const items = Array.from(repairQueue);
    repairQueue.clear();
    for (const item of items) {
      if (!item.isConnected) continue;
      clearBadgeRenderState(item);
      processSevenTVMessage(item, tributeContext);
      processNativeMessage(item, tributeContext);
    }
  };

  if (document.hidden) {
    repairRaf = window.setTimeout(runner, 50) as any;
  } else {
    repairRaf = requestAnimationFrame(runner) as any;
  }
}

function maybeRepairRemovedTributeBadge(mutation: MutationRecord): void {
  if (!(mutation.target instanceof Element)) return;
  const removedOwnBadge = Array.from(mutation.removedNodes).some((node) => {
    if (!(node instanceof Element)) return false;
    return node.classList.contains('tcb-badge-img') ||
      node.classList.contains('tcb-badge-list') ||
      node.classList.contains('tcb-badge-list-stv') ||
      node.querySelector('.tcb-badge-img, .tcb-badge-list, .tcb-badge-list-stv') != null;
  });
  const targetIsBadgeContainer = mutation.target.classList.contains('chat-line__message--badges') ||
    mutation.target.classList.contains('seventv-chat-user-badge-list') ||
    !!mutation.target.closest('.chat-line__message--badges, .seventv-chat-user-badge-list');
  if (!removedOwnBadge && !targetIsBadgeContainer) return;
  const message = mutation.target.closest<HTMLElement>('.chat-line__message, .seventv-message, .seventv-user-message');
  if (!message) return;
  const state = getBadgeRenderState(message);
  if (state === 'pending' || state === 'empty') return;
  if (message.querySelector('.tcb-badge-img, .tcb-badge-list, .tcb-badge-list-stv') != null) return;
  scheduleMessageRepair(message);
}

function maybeRepairChangedUsername(mutation: MutationRecord): void {
  const parent = mutation.target instanceof Text ? mutation.target.parentElement : mutation.target instanceof Element ? mutation.target : null;
  if (!parent) return;
  const name = parent.closest('.chat-author__display-name, .seventv-chat-user-username');
  if (!name) return;
  const message = name.closest<HTMLElement>('.chat-line__message, .seventv-message, .seventv-user-message');
  if (message) scheduleMessageRepair(message);
}

function startObserver(): void {
  if (!document.body) {
    window.setTimeout(startObserver, 100);
    return;
  }
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach(processAddedNode);
      if (mutation.type === 'childList') maybeRepairRemovedTributeBadge(mutation);
      if (mutation.type === 'characterData' || mutation.type === 'childList') maybeRepairChangedUsername(mutation);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  document.querySelectorAll('.seventv-message, .seventv-user-message').forEach((el) => processSevenTVMessage(el, tributeContext));
  document.querySelectorAll('.chat-line__message').forEach((el) => processNativeMessage(el, tributeContext));
  document.querySelectorAll(USERCARD_SELECTOR).forEach((el) => processUserCard(el, tributeContext));
}

function checkUrlChange(): void {
  if (location.href === lastUrl) return;
  lastUrl = location.href;
  const newChannel = extractChannelName();
  if (!newChannel) {
    resetChannelState(false);
    currentChannelName = null;
    scheduleDynamicStyles();
    return;
  }
  if (newChannel !== currentChannelName) {
    resetChannelState();
    currentChannelName = newChannel;
    scheduleDynamicStyles();
    startStartupScan(newChannel);
    initSocket(newChannel);
  }
}

function hookNavigation(): void {
  const originalPushState = history.pushState.bind(history);
  history.pushState = (...args) => {
    originalPushState(...args);
    checkUrlChange();
  };
  const originalReplaceState = history.replaceState.bind(history);
  history.replaceState = (...args) => {
    originalReplaceState(...args);
    checkUrlChange();
  };
  window.addEventListener('popstate', checkUrlChange);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !currentChannelName) return;
    onVisibilityRecover();
  });
}

export function startTributeBadgesContent(): void {
  initBadgeCards(fetchBadgeCard);
  bindSharedSocket();
  currentChannelName = extractChannelName();
  if (currentChannelName) {
    startStartupScan(currentChannelName);
    initSocket(currentChannelName);
  }
  startObserver();
  hookNavigation();

  // Обработчик GET_LOGIN удалён: отправителей нет ни одного. Он остался от
  // старого попапа, читавшего логин через content-скрипт; нынешний ходит
  // через Twitch OAuth. Заодно это было единственное прямое обращение
  // к chrome.* в кодовой базе, где везде используется полифилл.
}

export function subscribeRealtimeChannel(handlers: {
  onSocialRatingUpdate?: (payload: { channel: string; login: string; score: number; swag_score?: number; social_score?: number }) => void;
  onBadgeGrantsUpdated?: (payload: { channel: string }) => void;
}): () => void {
  if (handlers.onSocialRatingUpdate) socialRatingListeners.add(handlers.onSocialRatingUpdate);
  if (handlers.onBadgeGrantsUpdated) badgeGrantListeners.add(handlers.onBadgeGrantsUpdated);
  return () => {
    if (handlers.onSocialRatingUpdate) socialRatingListeners.delete(handlers.onSocialRatingUpdate);
    if (handlers.onBadgeGrantsUpdated) badgeGrantListeners.delete(handlers.onBadgeGrantsUpdated);
  };
}

/** Перерисовка текущего канала после сброса кэшей в фоне; в отличие от channel_refresh — без джиттера и без повторной инвалидации фона. */
export function refreshCurrentChannel(): void {
  const channelName = currentChannelName;
  if (!channelName) return;
  channelStyles.clearChannel(channelName);
  scheduleDynamicStyles();
  invalidateViewerBadgeCache(channelName);
  void fetchBadges(channelName);
}

export function inspectViewer(login: string): { channel: string | null; style: unknown; cached: unknown } {
  const channelName = currentChannelName;
  const normalized = normalizeLogin(login);
  if (!channelName || !normalized) return { channel: channelName, style: null, cached: null };
  return {
    channel: channelName,
    style: channelStyles.usersFor(channelName)[normalized] ?? null,
    cached: viewerBadgeCache[viewerBadgeKey(channelName, normalized)] ?? null,
  };
}
