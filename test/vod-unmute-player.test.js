const assert = require('node:assert/strict');
const test = require('node:test');

const { planSegments, waitForEvent, AHEAD_SEC } = require('../dist-types/features/vod-unmute/player.js');

const segments = Array.from({ length: 36 }, (_, i) => ({ url: `https://cdn.test/${i}-unmuted.mp4`, start: i * 10, duration: 10 }));

test('planSegments covers only a window ahead of the current time', () => {
  assert.equal(AHEAD_SEC, 60);
  assert.deepEqual(planSegments(segments, new Set(), 125), [12, 13, 14, 15, 16, 17, 18]);
});

test('planSegments skips segments already appended', () => {
  assert.deepEqual(planSegments(segments, new Set([12, 13]), 125), [14, 15, 16, 17, 18]);
});

test('planSegments returns nothing past the end of the range', () => {
  assert.deepEqual(planSegments(segments, new Set(), 400), []);
});

test('planSegments never plans a one-hour range at once', () => {
  const hour = Array.from({ length: 360 }, (_, i) => ({ url: `u${i}`, start: i * 10, duration: 10 }));
  assert.equal(planSegments(hour, new Set(), 0).length, 6);
});

test('waitForEvent resolves when the event fires', async () => {
  const target = new EventTarget();
  const waiting = waitForEvent(target, 'sourceopen', 1000);
  target.dispatchEvent(new Event('sourceopen'));
  await waiting;
});

test('waitForEvent rejects when the event never fires', async () => {
  await assert.rejects(waitForEvent(new EventTarget(), 'sourceopen', 20));
});

