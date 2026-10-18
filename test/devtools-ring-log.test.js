const assert = require('node:assert/strict');
const test = require('node:test');

const { RingLog } = require('../dist-types/devtools/ring-log.js');

test('keeps at most limit entries and counts dropped', () => {
  const log = new RingLog(3);
  for (let i = 0; i < 5; i += 1) log.push('in', `event${i}`, [{ i }]);
  const { entries, dropped } = log.since(0);
  assert.equal(entries.length, 3);
  assert.equal(dropped, 2);
  assert.deepEqual(entries.map((entry) => entry.event), ['event2', 'event3', 'event4']);
  assert.deepEqual(entries.map((entry) => entry.seq), [3, 4, 5]);
});

test('truncates large payloads', () => {
  const log = new RingLog(10, 100);
  log.push('in', 'big', ['x'.repeat(1000)]);
  const [entry] = log.since(0).entries;
  assert.equal(entry.payload.length, 100);
  assert.equal(entry.truncated, true);
});

test('since returns only newer entries', () => {
  const log = new RingLog(10);
  log.push('in', 'a', []);
  log.push('in', 'b', []);
  log.push('lifecycle', 'c', []);
  const { entries } = log.since(2);
  assert.deepEqual(entries.map((entry) => entry.event), ['c']);
  assert.equal(entries[0].kind, 'lifecycle');
});

test('reads the channel from the first argument', () => {
  const log = new RingLog(10);
  log.push('in', 'badge_update', [{ channel: 'foo', type: 'x' }]);
  log.push('in', 'joined_channel', [{ channel_name: 'bar' }]);
  log.push('in', 'hello', ['text']);
  assert.deepEqual(log.since(0).entries.map((entry) => entry.channel), ['foo', 'bar', null]);
});

test('circular payload falls back to String', () => {
  const log = new RingLog(10);
  const loop = {};
  loop.self = loop;
  log.push('in', 'loop', [loop]);
  assert.equal(log.since(0).entries[0].payload, '[object Object]');
});

test('clear empties the log but keeps counting', () => {
  const log = new RingLog(10);
  log.push('in', 'a', []);
  log.clear();
  assert.equal(log.since(0).entries.length, 0);
  log.push('in', 'b', []);
  assert.equal(log.since(0).entries[0].seq, 2);
});
