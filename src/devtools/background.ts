import browser from '../shared/browser';
import { getUpdateState } from '../shared/storage';
import { normalizeTwitchLogin } from '../shared/twitch';
import type { RequestCooldown } from '../shared/request-cooldown';
import type { ChannelSnapshotStore } from '../features/tribute-badges/snapshot-store';

const SNAPSHOT_STORAGE_PREFIX = 'channel-snapshot:';
const CACHE_KINDS = ['badges', 'snapshots', 'ratings', 'cooldowns'] as const;

export type CacheKind = (typeof CACHE_KINDS)[number];

export interface BackgroundDevDeps {
  checkForUpdate(): Promise<void>;
  clearBadges(): void;
  snapshots: Pick<ChannelSnapshotStore, 'clear' | 'describe' | 'answer' | 'revisionOf'>;
  cooldown: Pick<RequestCooldown, 'clearPrefix' | 'snapshot'>;
  clearRatings(): void;
  peekBadges(channel: string, login: string): unknown;
  peekRating(channel: string, login: string): unknown;
  aliases(): Promise<Record<string, string>>;
}

export interface InspectAnswer {
  source: 'snapshot' | 'cache' | 'none';
  viewer: unknown;
  badges: unknown;
  rating: unknown;
  alias: string | null;
  cooldowns: string[];
}

function loginOf(value: unknown): string | null {
  return typeof value === 'string' ? normalizeTwitchLogin(value) : null;
}

const badRequest = (): Promise<{ ok: false; error: 'bad_request' }> => Promise.resolve({ ok: false, error: 'bad_request' });

function isCacheKinds(value: unknown): value is CacheKind[] {
  return Array.isArray(value) && value.length > 0 && value.every((kind) => CACHE_KINDS.includes(kind));
}

/** После сна воркера в памяти записей нет, а копии в storage.session остаются, поэтому они чистятся по префиксу. */
async function clearStoredSnapshots(): Promise<void> {
  const area = browser.storage?.session;
  if (!area) return;
  const stored = await area.get(null) as Record<string, unknown>;
  const keys = Object.keys(stored).filter((key) => key.startsWith(SNAPSHOT_STORAGE_PREFIX));
  if (keys.length) await area.remove(keys);
}

async function clearCaches(kinds: CacheKind[], deps: BackgroundDevDeps): Promise<{ ok: true }> {
  if (kinds.includes('badges')) deps.clearBadges();
  if (kinds.includes('snapshots')) {
    await deps.snapshots.clear();
    await clearStoredSnapshots().catch(() => undefined);
  }
  if (kinds.includes('ratings')) deps.clearRatings();
  if (kinds.includes('cooldowns')) deps.cooldown.clearPrefix('');
  return { ok: true };
}

async function inspect(channel: string, login: string, deps: BackgroundDevDeps): Promise<InspectAnswer> {
  const aliases = await deps.aliases().catch(() => ({} as Record<string, string>));
  const cooldowns = Object.keys(deps.cooldown.snapshot()).filter((key) => key.includes(channel) || key.includes(login));
  const common = { rating: deps.peekRating(channel, login), alias: aliases[login] ?? null, cooldowns };
  if (deps.snapshots.revisionOf(channel) !== null) {
    const answer = await deps.snapshots.answer(channel, [login]);
    if (answer) return { source: 'snapshot', viewer: answer.viewers[login] ?? null, badges: answer.badges, ...common };
  }
  const cached = deps.peekBadges(channel, login);
  return { source: cached ? 'cache' : 'none', viewer: cached, badges: null, ...common };
}

export function handleDevtoolsMessage(message: { type: string }, deps: BackgroundDevDeps): Promise<unknown> | undefined {
  const body = message as { type: string; kinds?: unknown; channel?: unknown; login?: unknown };
  switch (message.type) {
    case 'devtools:checkUpdate':
      return deps.checkForUpdate().then(getUpdateState).then((state) => ({ ok: true, state }));
    case 'devtools:clearCache':
      return isCacheKinds(body.kinds) ? clearCaches(body.kinds, deps) : badRequest();
    case 'devtools:inspect': {
      const channel = loginOf(body.channel);
      const login = loginOf(body.login);
      return channel && login ? inspect(channel, login, deps) : badRequest();
    }
    case 'devtools:snapshotInfo': {
      const channel = loginOf(body.channel);
      return channel ? Promise.resolve(deps.snapshots.describe(channel)) : badRequest();
    }
    default:
      return undefined;
  }
}
