const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/build-globals').defineBuildGlobals();
const chrome = require('./helpers/extension-env').stubExtensionApis();

const requests = [];
const routes = new Map();
global.fetch = async (url) => {
  requests.push(String(url));
  const route = routes.get(new URL(String(url)).pathname);
  if (!route) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
  return route();
};

function json(status, body) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body };
}

require('../dist-types/app/background.js');
const [listener] = chrome.__runtimeMessageListeners;
const send = (message) => listener(message, { id: 'test-extension-id' });
const badgeRequests = (channel) => requests.filter((url) => url.includes(`/channels/${channel}/badges`)).length;

test('clearCache badges forces a refetch', async () => {
  routes.set('/api/v3/channels/legacychan/badges', () => json(200, {
    data: { badges: {}, font_presets: {}, viewers: { alice: { badge_ids: [], name_color: '#123456' } } },
  }));
  await send({ type: 'SNAPSHOT_OPEN', channelLogin: 'legacychan' });
  await send({ type: 'FETCH_CHANNEL_BADGES', channelLogin: 'legacychan', logins: ['alice'] });
  await send({ type: 'FETCH_CHANNEL_BADGES', channelLogin: 'legacychan', logins: ['alice'] });
  assert.equal(badgeRequests('legacychan'), 1);

  const inspected = await send({ type: 'devtools:inspect', channel: 'legacychan', login: 'alice' });
  assert.equal(inspected.source, 'cache');
  assert.equal(inspected.viewer.name_color, '#123456');

  assert.deepEqual(await send({ type: 'devtools:clearCache', kinds: ['badges'] }), { ok: true });
  assert.equal((await send({ type: 'devtools:inspect', channel: 'legacychan', login: 'alice' })).source, 'none');
  await send({ type: 'FETCH_CHANNEL_BADGES', channelLogin: 'legacychan', logins: ['alice'] });
  assert.equal(badgeRequests('legacychan'), 2);
});

test('inspect reports the snapshot source and snapshotInfo describes it', async () => {
  routes.set('/api/v3/channels/snapchan/snapshot', () => json(200, {
    success: true,
    data: {
      channel: { login: 'snapchan' },
      rev: 4,
      global_rev: 2,
      badges: { b1: { image_url: '/b1.png' } },
      font_presets: {},
      viewers: { alice: { badge_ids: ['b1'] } },
    },
  }));
  await send({ type: 'SNAPSHOT_OPEN', channelLogin: 'snapchan' });

  const inspected = await send({ type: 'devtools:inspect', channel: 'snapchan', login: 'alice' });
  assert.equal(inspected.source, 'snapshot');
  assert.deepEqual(inspected.viewer, { badge_ids: ['b1'] });
  assert.deepEqual(inspected.badges, { b1: { image_url: '/b1.png' } });

  const info = await send({ type: 'devtools:snapshotInfo', channel: 'snapchan' });
  assert.equal(info.mode, 'snapshot');
  assert.equal(info.rev, 4);
  assert.equal(info.viewers, 1);
});

test('clearCache snapshots and cooldowns empty their stores', async () => {
  assert.deepEqual(await send({ type: 'devtools:clearCache', kinds: ['snapshots', 'cooldowns', 'ratings'] }), { ok: true });
  assert.equal(await send({ type: 'devtools:snapshotInfo', channel: 'snapchan' }), null);
});

test('devtools messages reject malformed input', async () => {
  assert.deepEqual(await send({ type: 'devtools:inspect', channel: 'snapchan', login: 'Not A Login!' }), { ok: false, error: 'bad_request' });
  assert.deepEqual(await send({ type: 'devtools:clearCache', kinds: ['everything'] }), { ok: false, error: 'bad_request' });
});
