const assert = require('node:assert/strict');
const test = require('node:test');

const { createRedirectManager } = require('../dist-types/features/vod-unmute/redirect-manager.js');

const REQUEST = { host: 'd1.cloudfront.net', vodPath: 'abc_1', numbers: ['108', '109'] };

function fakeApi({ granted = true, rules = [] } = {}) {
  const state = { rules: [...rules], origins: null, updates: 0 };
  return {
    state,
    api: {
      async getSessionRules() {
        return state.rules.map((rule) => ({ ...rule }));
      },
      async updateSessionRules({ removeRuleIds = [], addRules = [] }) {
        state.updates += 1;
        state.rules = state.rules.filter((rule) => !removeRuleIds.includes(rule.id)).concat(addRules);
      },
      async isRegexSupported() {
        return true;
      },
      async hasOrigins(origins) {
        state.origins = origins;
        return granted;
      },
    },
  };
}

const tabRule = (id, tabId) => ({ id, condition: { tabIds: [tabId] } });

test('install adds rules for the tab after checking the CDN host and Twitch origins', async () => {
  const { api, state } = fakeApi();
  const manager = createRedirectManager(api);
  assert.equal((await manager.install(5, REQUEST)).ok, true);
  assert.deepEqual(state.origins, ['https://d1.cloudfront.net/*', 'https://www.twitch.tv/*']);
  assert.equal(state.rules.length, 1);
  assert.deepEqual(state.rules[0].condition.tabIds, [5]);
});

test('without host permissions nothing is installed', async () => {
  const { api, state } = fakeApi({ granted: false });
  assert.equal((await createRedirectManager(api).install(5, REQUEST)).ok, false);
  assert.equal(state.updates, 0);
});

test('a new install replaces the tab rules and keeps ids unique across tabs', async () => {
  const { api, state } = fakeApi({ rules: [tabRule(1, 5), tabRule(2, 9)] });
  const manager = createRedirectManager(api);
  await manager.install(5, REQUEST);
  assert.deepEqual(state.rules.map((rule) => rule.id), [2, 3]);
  assert.deepEqual(state.rules[1].condition.tabIds, [5]);
});

test('clear removes only that tab rules', async () => {
  const { api, state } = fakeApi({ rules: [tabRule(1, 5), tabRule(2, 9), tabRule(3, 5)] });
  await createRedirectManager(api).clear(5);
  assert.deepEqual(state.rules.map((rule) => rule.id), [2]);
});

test('clear without rules does not touch the API', async () => {
  const { api, state } = fakeApi({ rules: [tabRule(2, 9)] });
  await createRedirectManager(api).clear(5);
  assert.equal(state.updates, 0);
});

test('calls run one after another so a clear sent after an install wins', async () => {
  const { api, state } = fakeApi();
  const manager = createRedirectManager(api);
  const installed = manager.install(5, REQUEST);
  const cleared = manager.clear(5);
  await Promise.all([installed, cleared]);
  assert.deepEqual(state.rules, []);
});

test('an API failure resolves to false and does not block later calls', async () => {
  const { api, state } = fakeApi();
  const original = api.updateSessionRules;
  api.updateSessionRules = async () => {
    throw new Error('quota');
  };
  const manager = createRedirectManager(api);
  assert.equal((await manager.install(5, REQUEST)).ok, false);
  api.updateSessionRules = original;
  assert.equal((await manager.install(5, REQUEST)).ok, true);
  assert.equal(state.rules.length, 1);
});

test('numbers per rule shrink until every regex fits', async () => {
  const { api, state } = fakeApi();
  let checks = 0;
  api.isRegexSupported = async (regex) => {
    checks += 1;
    return regex.split('|').length <= 2;
  };
  const request = { ...REQUEST, numbers: ['1', '2', '3', '4', '5'] };
  assert.equal((await createRedirectManager(api).install(5, request)).ok, true);
  assert.equal(state.rules.length, 3);
  assert.ok(checks > 3);
});

test('when no regex fits nothing is installed', async () => {
  const { api, state } = fakeApi();
  api.isRegexSupported = async () => false;
  assert.equal((await createRedirectManager(api).install(5, REQUEST)).ok, false);
  assert.equal(state.updates, 0);
});

test('a refused install still removes the tab rules left from an earlier page', async () => {
  const { api, state } = fakeApi({ granted: false, rules: [tabRule(1, 5), tabRule(2, 9)] });
  assert.equal((await createRedirectManager(api).install(5, REQUEST)).ok, false);
  assert.deepEqual(state.rules.map((rule) => rule.id), [2]);
});
