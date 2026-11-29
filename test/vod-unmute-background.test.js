const assert = require('node:assert/strict');
const test = require('node:test');

require('./helpers/build-globals').defineBuildGlobals();
const fake = require('./helpers/fake-browser').installFakeBrowser();

const rules = [];
fake.permissions = { contains: async () => true };
fake.declarativeNetRequest = {
  getSessionRules: async () => rules.map((rule) => ({ ...rule })),
  updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
    const kept = rules.filter((rule) => !removeRuleIds.includes(rule.id));
    rules.splice(0, rules.length, ...kept, ...addRules);
  },
  isRegexSupported: async () => ({ isSupported: true }),
};

const { handleVodUnmuteMessage } = require('../dist-types/features/vod-unmute/background.js');

const REQUEST = { host: 'd1.cloudfront.net', vodPath: 'abc_1', numbers: ['108', '109'] };
const SENDER = { tab: { id: 5 } };

test('the devtools overlay-only switch refuses the redirect and drops the tab rules', async () => {
  rules.push({ id: 1, condition: { tabIds: [5] } }, { id: 2, condition: { tabIds: [9] } });
  await fake.storage.local.set({ svagaplus_devtools: { vodOverlayOnly: true } });
  const result = await handleVodUnmuteMessage('vodUnmute:redirect', { request: REQUEST }, SENDER);
  assert.equal(result.ok, false);
  assert.match(result.reason, /overlay only/);
  assert.deepEqual(rules.map((rule) => rule.id), [2]);
  rules.length = 0;
});

test('without the switch the redirect is installed for the tab', async () => {
  await fake.storage.local.set({ svagaplus_devtools: { vodOverlayOnly: false } });
  const result = await handleVodUnmuteMessage('vodUnmute:redirect', { request: REQUEST }, SENDER);
  assert.equal(result.ok, true);
  assert.equal(rules.length, 1);
});
