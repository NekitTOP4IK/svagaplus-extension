const assert = require('node:assert/strict');
const test = require('node:test');

require('./helpers/build-globals').defineBuildGlobals();
const { installFakeBrowser } = require('./helpers/fake-browser');

const fake = installFakeBrowser();
const listeners = [];
fake.runtime.onMessage = { addListener: (fn) => listeners.push(fn) };

const { startDevtoolsContent } = require('../dist-types/devtools/content.js');

const calls = { refresh: 0, inspected: [] };
startDevtoolsContent({
  refreshCurrentChannel: () => {
    calls.refresh += 1;
  },
  inspectViewer: (login) => {
    calls.inspected.push(login);
    return { channel: 'foo', style: { name_color: '#fff' }, cached: null };
  },
});
const send = (message) => listeners[0](message);

test('reset and inspect reach the tab deps', async () => {
  assert.deepEqual(await send({ type: 'devtools:resetTab' }), { ok: true });
  assert.equal(calls.refresh, 1);
  assert.deepEqual(await send({ type: 'devtools:inspectTab', login: 'alice' }), {
    channel: 'foo',
    style: { name_color: '#fff' },
    cached: null,
  });
  assert.deepEqual(calls.inspected, ['alice']);
});

test('messages that are not for devtools are left to other listeners', () => {
  assert.equal(send({ type: 'settings:changed' }), undefined);
  assert.equal(send({ type: 'devtools:unknown' }), undefined);
  assert.equal(send(null), undefined);
});

test('room info works before any socket exists', async () => {
  const room = await send({ type: 'devtools:room' });
  assert.equal(room.connected, false);
  assert.equal(room.reconnects, 0);
  assert.equal(room.joinAck, null);
  assert.deepEqual(await send({ type: 'devtools:drop' }), { ok: false });
});
