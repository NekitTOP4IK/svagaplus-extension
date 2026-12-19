const assert = require('node:assert/strict');
const test = require('node:test');

require('./helpers/build-globals').defineBuildGlobals();

const {
  EMPTY_OVERRIDES,
  parseOverrides,
  describeOverrides,
  installTargetOf,
  previewNotice,
  mergeLocalBanners,
  withRating,
  nextLocalBannerId,
} = require('../dist-types/devtools/model.js');

const NOW = 1_800_000_000_000;
const SITE = 'https://svaga.test';

const localBanner = (id, patch = {}) => ({
  id,
  type: 'danger',
  title: 'Локальный',
  message: 'проверка',
  dismissible: true,
  targets: ['chat', 'popup'],
  maintenance: null,
  ...patch,
});

const overrides = (patch) => ({ ...EMPTY_OVERRIDES, ...patch });

test('parseOverrides tolerates garbage', () => {
  assert.deepEqual(parseOverrides(null), EMPTY_OVERRIDES);
  assert.deepEqual(parseOverrides('nope'), EMPTY_OVERRIDES);
  assert.deepEqual(
    parseOverrides({
      version: 5,
      installTarget: 'carrier-pigeon',
      ratings: { 'Bad Login!': { swag: 1, social: 1 }, ok_login: { swag: 1.5, social: 2 } },
      localBanners: [{ id: 3, type: 'info', message: 'x' }],
      localDismissed: ['a'],
      preview: { update: 'party', connection: 'yes' },
    }),
    EMPTY_OVERRIDES,
  );
});

test('parseOverrides keeps valid values', () => {
  const parsed = parseOverrides({
    version: '9.9.9',
    installTarget: 'zip',
    ratings: { SomeOne: { swag: -3, social: 7 } },
    localBanners: [localBanner(-1)],
    localDismissed: [-2],
    preview: { update: 'warning', connection: true },
  });
  assert.equal(parsed.version, '9.9.9');
  assert.equal(parsed.installTarget, 'zip');
  assert.deepEqual(parsed.ratings, { someone: { swag: -3, social: 7 } });
  assert.deepEqual(parsed.localBanners, [localBanner(-1)]);
  assert.deepEqual(parsed.localDismissed, [-2]);
  assert.deepEqual(parsed.preview, { update: 'warning', connection: true, restoredAt: null });
  assert.equal(parseOverrides({ preview: { restoredAt: 1_000 } }).preview.restoredAt, 1_000);
  assert.equal(parseOverrides({ preview: { restoredAt: 'soon' } }).preview.restoredAt, null);
});

test('describeOverrides lists only active ones', () => {
  assert.deepEqual(describeOverrides(EMPTY_OVERRIDES), []);
  assert.deepEqual(describeOverrides(overrides({ version: '9.9.9', ratings: { abc: { swag: 1, social: 2 } } })), [
    'версия 9.9.9',
    'рейтинг: abc',
  ]);
  assert.deepEqual(
    describeOverrides(overrides({
      installTarget: 'zip',
      localBanners: [localBanner(-1), localBanner(-2)],
      preview: { update: 'update', connection: true },
    })),
    ['установка: zip', 'локальных баннеров: 2', 'предпросмотр: обновление', 'предпросмотр: соединение'],
  );
});

test('overlay-only VOD unmute is kept only as true and shows on the strip', () => {
  assert.equal(parseOverrides({ vodOverlayOnly: true }).vodOverlayOnly, true);
  assert.equal(parseOverrides({ vodOverlayOnly: 'yes' }).vodOverlayOnly, false);
  assert.equal(EMPTY_OVERRIDES.vodOverlayOnly, false);
  assert.deepEqual(describeOverrides(overrides({ vodOverlayOnly: true })), ['анмут VOD: только оверлей']);
});

test('installTargetOf maps each override', () => {
  assert.deepEqual(installTargetOf('store'), { firefox: false, storeInstall: true });
  assert.deepEqual(installTargetOf('zip'), { firefox: false, storeInstall: false });
  assert.deepEqual(installTargetOf('firefox'), { firefox: true, storeInstall: false });
});

test('previewNotice reuses real copy', () => {
  const update = previewNotice('update', '1.4.0', NOW, SITE);
  assert.equal(update.tone, 'update');
  assert.equal(update.version, '1.4.1');
  assert.equal(update.text, 'СВАГА+ — Доступно обновление');
  assert.equal(previewNotice('warning', '1.4.0', NOW, SITE).text, 'Версия больше не поддерживается');
  assert.equal(previewNotice('success', '1.4.0', NOW, SITE).text, 'СВАГА+ — Обновление завершено');
});

test('mergeLocalBanners appends after server banners and skips dismissed local ones', () => {
  const server = { id: 7, type: 'info', title: null, message: 's', dismissible: true, targets: ['chat'], maintenance: null };
  const state = { snapshot: { revision: 'r1', banners: [server] }, dismissed: [7] };
  const merged = mergeLocalBanners(state, overrides({ localBanners: [localBanner(-1), localBanner(-2)], localDismissed: [-2] }));
  assert.deepEqual(merged.snapshot.banners.map((banner) => banner.id), [7, -1]);
  assert.equal(merged.snapshot.revision, 'r1');
  assert.deepEqual(merged.dismissed, [7]);

  const empty = mergeLocalBanners({ snapshot: null, dismissed: [] }, overrides({ localBanners: [localBanner(-1)] }));
  assert.equal(empty.snapshot.revision, 'local');
  assert.deepEqual(empty.snapshot.banners.map((banner) => banner.id), [-1]);

  assert.equal(mergeLocalBanners(state, EMPTY_OVERRIDES), state);
});

test('withRating swaps numbers but keeps null', () => {
  assert.equal(withRating(null, { swag: 5, social: 1 }), null);
  const rating = { score: 1, swag_score: 1, social_score: 0, isLowRating: false };
  assert.equal(withRating(rating, undefined), rating);
  assert.deepEqual(withRating(rating, { swag: -3, social: 7 }), { score: -3, swag_score: -3, social_score: 7, isLowRating: true });
  assert.deepEqual(withRating({ swag_score: 2, enabled: true }, { swag: 4, social: 1 }), {
    score: 4,
    swag_score: 4,
    social_score: 1,
    enabled: true,
  });
});

test('nextLocalBannerId counts down from -1', () => {
  assert.equal(nextLocalBannerId(EMPTY_OVERRIDES), -1);
  assert.equal(nextLocalBannerId(overrides({ localBanners: [localBanner(-1), localBanner(-4)] })), -5);
});
