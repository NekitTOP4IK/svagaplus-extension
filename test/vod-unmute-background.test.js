const assert = require('node:assert/strict');
const test = require('node:test');

require('./helpers/build-globals').defineBuildGlobals();
const fake = require('./helpers/fake-browser').installFakeBrowser();

const rules = [];
fake.permissions = { contains: async () => true };
const regexChecks = [];
fake.declarativeNetRequest = {
  getSessionRules: async () => rules.map((rule) => ({ ...rule })),
  updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
    const kept = rules.filter((rule) => !removeRuleIds.includes(rule.id));
    rules.splice(0, rules.length, ...kept, ...addRules);
  },
  isRegexSupported: async (options) => {
    regexChecks.push(options);
    return { isSupported: true };
  },
};

const { handleVodUnmuteMessage, clearServerChannelsCache } = require('../dist-types/features/vod-unmute/background.js');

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
  regexChecks.length = 0;
  await fake.storage.local.set({ svagaplus_devtools: { vodOverlayOnly: false } });
  const result = await handleVodUnmuteMessage('vodUnmute:redirect', { request: REQUEST }, SENDER);
  assert.equal(result.ok, true);
  assert.equal(rules.length, 1);
  assert.equal(regexChecks.length, 1);
  assert.equal(regexChecks[0].requireCapturing, true);
});

const CHANNELS_BODY = { success: true, data: { items: [{ login: 'streamer', vod: 'everyone', ready_vods: [111] }] } };
const RECORDING_BODY = {
  success: true,
  data: { audio: { init: 'init.mp4', segments: [1, 2], lead_in: [], time_base: null }, expires: 2000000000, key: 'abc' },
};

function stubFetch(responder) {
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init && init.headers });
    const { status = 200, body = {} } = await responder(String(url));
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return calls;
}

async function resetServerState(settings = {}, account = null) {
  clearServerChannelsCache();
  await fake.storage.local.set({ svagaplus_settings: settings });
  await fake.storage.local.set({ svagaplus_viewer_account: account });
}

const ACCOUNT = { token: 'tok-1', twitchLogin: 'viewer', avatarUrl: null, telegramLinked: false, lastCheckedAt: 1 };

test('serverChannels caches the list for the next call and reports signedIn', async () => {
  await resetServerState({}, ACCOUNT);
  const calls = stubFetch(() => ({ body: CHANNELS_BODY }));
  const first = await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER);
  const second = await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER);
  assert.equal(first.ok, true);
  assert.equal(first.signedIn, true);
  assert.deepEqual(first.channels, [{ login: 'streamer', mode: 'everyone', readyVods: ['111'] }]);
  assert.deepEqual(second, first);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.test/api/v3/vod-segments/channels');
  assert.equal(calls[0].headers, undefined);
});

test('serverChannels does not cache a failed fetch and works without a token', async () => {
  await resetServerState();
  let fail = true;
  const calls = stubFetch(() => (fail ? { status: 500 } : { body: CHANNELS_BODY }));
  assert.deepEqual(await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER), { ok: false });
  fail = false;
  const result = await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER);
  assert.equal(result.ok, true);
  assert.equal(result.signedIn, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].headers, undefined);
});

test('serverChannels answers a network error with ok false', async () => {
  await resetServerState();
  global.fetch = async () => { throw new Error('offline'); };
  assert.deepEqual(await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER), { ok: false });
});

test('serverChannels makes no request once the offer was shown and the setting is off', async () => {
  await resetServerState({ vodServerAudioEnabled: false, vodServerAudioOffered: true });
  const calls = stubFetch(() => ({ body: CHANNELS_BODY }));
  assert.deepEqual(await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER), { ok: false });
  assert.equal(calls.length, 0);
});

test('serverRecording makes no request while the setting is off', async () => {
  await resetServerState({ vodServerAudioEnabled: false });
  const calls = stubFetch(() => ({ body: RECORDING_BODY }));
  const result = await handleVodUnmuteMessage('vodUnmute:serverRecording', { vodId: '123' }, SENDER);
  assert.deepEqual(result, { ok: false, status: 0 });
  assert.equal(calls.length, 0);
});

test('serverRecording rejects a malformed vod id without a request', async () => {
  await resetServerState({ vodServerAudioEnabled: true });
  const calls = stubFetch(() => ({ body: RECORDING_BODY }));
  const result = await handleVodUnmuteMessage('vodUnmute:serverRecording', { vodId: '12/../3' }, SENDER);
  assert.deepEqual(result, { ok: false, status: 0 });
  assert.equal(calls.length, 0);
});

test('serverRecording passes the status of a refusal through', async () => {
  await resetServerState({ vodServerAudioEnabled: true });
  stubFetch(() => ({ status: 403 }));
  assert.deepEqual(
    await handleVodUnmuteMessage('vodUnmute:serverRecording', { vodId: '123' }, SENDER),
    { ok: false, status: 403 },
  );
  stubFetch(() => ({ status: 404 }));
  assert.deepEqual(
    await handleVodUnmuteMessage('vodUnmute:serverRecording', { vodId: '123' }, SENDER),
    { ok: false, status: 404 },
  );
});

test('serverRecording sends the viewer token and returns the parsed audio', async () => {
  await resetServerState({ vodServerAudioEnabled: true }, ACCOUNT);
  const calls = stubFetch(() => ({ body: RECORDING_BODY }));
  const result = await handleVodUnmuteMessage('vodUnmute:serverRecording', { vodId: '123' }, SENDER);
  assert.equal(result.ok, true);
  assert.equal(result.audio.init, 'init.mp4');
  assert.equal(result.audio.baseUrl, 'https://example.test/api/v3/vod-segments/123/audio_only/');
  assert.equal(calls[0].url, 'https://example.test/api/v3/vod-segments/123');
  assert.equal(calls[0].headers.Authorization, 'Bearer tok-1');
});

test('serverRecording answers a network error with status 0', async () => {
  await resetServerState({ vodServerAudioEnabled: true });
  global.fetch = async () => { throw new Error('offline'); };
  assert.deepEqual(
    await handleVodUnmuteMessage('vodUnmute:serverRecording', { vodId: '123' }, SENDER),
    { ok: false, status: 0 },
  );
});

test('serverOffer enable turns both settings on and broadcasts', async () => {
  await resetServerState();
  const broadcasts = [];
  const deps = { broadcastSettingsChanged: async (settings) => { broadcasts.push(settings); } };
  const result = await handleVodUnmuteMessage('vodUnmute:serverOffer', { action: 'enable' }, SENDER, deps);
  assert.deepEqual(result, { ok: true });
  const stored = fake.store.svagaplus_settings;
  assert.equal(stored.vodServerAudioEnabled, true);
  assert.equal(stored.vodServerAudioOffered, true);
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].vodServerAudioEnabled, true);
});

test('serverOffer dismiss only marks the offer as shown', async () => {
  await resetServerState();
  const broadcasts = [];
  const deps = { broadcastSettingsChanged: async (settings) => { broadcasts.push(settings); } };
  const result = await handleVodUnmuteMessage('vodUnmute:serverOffer', { action: 'dismiss' }, SENDER, deps);
  assert.deepEqual(result, { ok: true });
  const stored = fake.store.svagaplus_settings;
  assert.equal(stored.vodServerAudioEnabled, false);
  assert.equal(stored.vodServerAudioOffered, true);
  assert.equal(broadcasts.length, 1);
});

test('serverOffer shown marks the offer as shown without a broadcast', async () => {
  await resetServerState();
  const broadcasts = [];
  const deps = { broadcastSettingsChanged: async (settings) => { broadcasts.push(settings); } };
  const result = await handleVodUnmuteMessage('vodUnmute:serverOffer', { action: 'shown' }, SENDER, deps);
  assert.deepEqual(result, { ok: true });
  const stored = fake.store.svagaplus_settings;
  assert.equal(stored.vodServerAudioEnabled, false);
  assert.equal(stored.vodServerAudioOffered, true);
  assert.equal(broadcasts.length, 0);
});

test('serverOffer rejects an unknown action', async () => {
  await resetServerState();
  const result = await handleVodUnmuteMessage('vodUnmute:serverOffer', { action: 'nope' }, SENDER);
  assert.deepEqual(result, { ok: false });
});

test('serverChannels refetches after the 5 minute cache expires', async () => {
  await resetServerState();
  const calls = stubFetch(() => ({ body: CHANNELS_BODY }));
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER);
    now += 5 * 60 * 1000 - 1;
    await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER);
    assert.equal(calls.length, 1);
    now += 2;
    await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER);
    assert.equal(calls.length, 2);
  } finally {
    Date.now = realNow;
  }
});

test('serverChannels is still requested when the setting is on and the offer was shown', async () => {
  await resetServerState({ vodServerAudioEnabled: true, vodServerAudioOffered: true });
  const calls = stubFetch(() => ({ body: CHANNELS_BODY }));
  const result = await handleVodUnmuteMessage('vodUnmute:serverChannels', {}, SENDER);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
});
