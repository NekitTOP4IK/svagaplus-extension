const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/build-globals').defineBuildGlobals();
const chrome = require('./helpers/extension-env').stubExtensionApis();

const store = {};
chrome.storage.local = {
  get: async (keys) => {
    if (keys === null || keys === undefined) return { ...store };
    const list = Array.isArray(keys) ? keys : [keys];
    return Object.fromEntries(list.filter((key) => key in store).map((key) => [key, store[key]]));
  },
  set: async (values) => {
    Object.assign(store, values);
  },
  remove: async (keys) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
  },
};

const routes = new Map();
global.fetch = async (url) => {
  const route = routes.get(new URL(String(url)).pathname);
  const body = route ? route() : null;
  return {
    ok: !!route,
    status: route ? 200 : 404,
    headers: { get: () => null },
    json: async () => body,
  };
};

require('../dist-types/app/background.js');
const [listener] = chrome.__runtimeMessageListeners;
const send = (message) => listener(message, { id: 'test-extension-id' });
const ratingPath = (channel, login) => `/api/v3/social/channels/${channel}/viewers/${login}/rating`;

test('FETCH_RATING answers with the override', async () => {
  routes.set(ratingPath('chan', 'alice'), () => ({ data: { enabled: true, swag_score: 1, social_score: 2 } }));
  store.svagaplus_devtools = { ratings: { alice: { swag: -5, social: 9 } } };
  const rating = await send({ type: 'FETCH_RATING', login: 'alice', channelLogin: 'chan' });
  assert.equal(rating.swag_score, -5);
  assert.equal(rating.score, -5);
  assert.equal(rating.social_score, 9);
  assert.equal(rating.isLowRating, true);
});

test('disabled channel stays null', async () => {
  routes.set(ratingPath('off', 'alice'), () => ({ data: { enabled: false, swag_score: 1 } }));
  store.svagaplus_devtools = { ratings: { alice: { swag: -5, social: 9 } } };
  assert.equal(await send({ type: 'FETCH_RATING', login: 'alice', channelLogin: 'off' }), null);
});

test('GET_USER_RATING uses the viewer login', async () => {
  store.svagaplus_viewer_account = { token: 't', twitchLogin: 'myself', avatarUrl: null, telegramLinked: true, lastCheckedAt: 1 };
  routes.set(ratingPath('chan', 'myself'), () => ({ data: { enabled: true, swag_score: 3, social_score: 4 } }));
  store.svagaplus_devtools = { ratings: { myself: { swag: 100, social: -1 } } };
  assert.deepEqual(await send({ type: 'GET_USER_RATING', channelLogin: 'chan' }), {
    score: 100,
    swag_score: 100,
    social_score: -1,
    enabled: true,
  });
});
