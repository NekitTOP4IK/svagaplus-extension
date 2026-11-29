const assert = require('node:assert/strict');
const test = require('node:test');

const { decideSync, INITIAL_SYNC_STATE, MAX_DRIFT_SEC, WARMUP_SEC } = require('../dist-types/features/vod-unmute/sync.js');

const RANGES = [{ start: 120, end: 150, playFrom: 120 }];
const video = (patch) => ({ currentTime: 130, paused: false, waiting: false, playbackRate: 1, volume: 1, muted: false, ...patch });
const audio = (patch) => ({ currentTime: 130, ready: true, ...patch });

function run(ticks, ranges = RANGES) {
  let state = INITIAL_SYNC_STATE;
  let action = null;
  for (const [v, a, now] of ticks) {
    ({ action, state } = decideSync(video(v), audio(a), ranges, state, now));
  }
  return { action, state };
}

test('outside ranges the audio stays paused', () => {
  const { action } = run([[{ currentTime: 50 }, { currentTime: 0 }, 0]]);
  assert.equal(action.activeRange, null);
  assert.equal(action.play, false);
  assert.equal(action.seekTo, null);
});

test('inside a range a playing video plays audio', () => {
  const { action } = run([[{ currentTime: 130 }, { currentTime: 130.05 }, 0]]);
  assert.equal(action.activeRange, 0);
  assert.equal(action.play, true);
  assert.equal(action.seekTo, null);
});

test('drift above 0.15 s seeks audio to video time', () => {
  assert.equal(MAX_DRIFT_SEC, 0.15);
  const { action } = run([[{ currentTime: 130 }, { currentTime: 130.3 }, 0]]);
  assert.equal(action.seekTo, 130);
});

test('paused or waiting video pauses audio', () => {
  assert.equal(run([[{ paused: true }, {}, 0]]).action.play, false);
  assert.equal(run([[{ waiting: true }, {}, 0]]).action.play, false);
});

test('rate, volume and mute follow the video', () => {
  const { action } = run([[{ playbackRate: 1.5, volume: 0.4, muted: true }, {}, 0]]);
  assert.equal(action.playbackRate, 1.5);
  assert.equal(action.volume, 0.4);
  assert.equal(action.muted, true);
});

test('user seek into a range is not counted as a correction', () => {
  const { action, state } = run([
    [{ currentTime: 50 }, { currentTime: 0 }, 0],
    [{ currentTime: 135 }, { currentTime: 0 }, 250],
  ]);
  assert.equal(action.seekTo, 135);
  assert.equal(state.corrections.length, 0);
});

test('three drift corrections within 10 s disable the range', () => {
  const { action, state } = run([
    [{ currentTime: 130 }, { currentTime: 130 }, 0],
    [{ currentTime: 130.25 }, { currentTime: 130.75 }, 250],
    [{ currentTime: 130.5 }, { currentTime: 131 }, 500],
    [{ currentTime: 130.75 }, { currentTime: 131.25 }, 750],
  ]);
  assert.deepEqual(state.disabled, [0]);
  assert.equal(action.play, false);
  const next = decideSync(video({ currentTime: 131 }), audio({ currentTime: 131 }), RANGES, state, 1000);
  assert.equal(next.action.play, false);
  assert.equal(next.action.activeRange, null);
});

test('corrections older than 10 s are forgotten', () => {
  const { state } = run([
    [{ currentTime: 130 }, { currentTime: 130 }, 0],
    [{ currentTime: 130.25 }, { currentTime: 130.75 }, 250],
    [{ currentTime: 130.5 }, { currentTime: 131 }, 500],
    [{ currentTime: 141.5 }, { currentTime: 141.5 }, 11500],
    [{ currentTime: 141.75 }, { currentTime: 142.25 }, 11750],
  ]);
  assert.deepEqual(state.disabled, []);
  assert.equal(state.corrections.length, 1);
});

test('corrections while audio is not ready are not counted', () => {
  const { action, state } = run([
    [{ currentTime: 130 }, { currentTime: 130 }, 0],
    [{ currentTime: 130.25 }, { currentTime: 130.75, ready: false }, 250],
  ]);
  assert.equal(action.seekTo, 130.25);
  assert.equal(state.corrections.length, 0);
});

test('corrections while the video is paused are not counted', () => {
  const { action, state } = run([
    [{ currentTime: 130, paused: true }, { currentTime: 130 }, 0],
    [{ currentTime: 130, paused: true }, { currentTime: 130.5 }, 250],
  ]);
  assert.equal(action.seekTo, 130);
  assert.equal(state.corrections.length, 0);
});

test('leaving a range at its end pauses audio', () => {
  const { action } = run([[{ currentTime: 150 }, { currentTime: 149.9 }, 0]]);
  assert.equal(action.activeRange, null);
  assert.equal(action.play, false);
});

test('a disabled range does not block the next one', () => {
  const ranges = [{ start: 120, end: 150, playFrom: 120 }, { start: 300, end: 330, playFrom: 300 }];
  const state = { ...INITIAL_SYNC_STATE, disabled: [0] };
  const { action } = decideSync(video({ currentTime: 310 }), audio({ currentTime: 310 }), ranges, state, 0);
  assert.equal(action.activeRange, 1);
  assert.equal(action.play, true);
});

const LEAD = [{ start: 120, end: 150, playFrom: 110 }];

test('audio warms up silently 2 s before a range with a lead-in', () => {
  assert.equal(WARMUP_SEC, 2);
  const { action } = run([[{ currentTime: 118.5 }, { currentTime: 0 }, 0]], LEAD);
  assert.equal(action.activeRange, 0);
  assert.equal(action.play, true);
  assert.equal(action.seekTo, 118.5);
  assert.equal(action.audible, false);
});

test('before the warm-up window the audio stays paused', () => {
  const { action } = run([[{ currentTime: 117.5 }, { currentTime: 0 }, 0]], LEAD);
  assert.equal(action.activeRange, null);
  assert.equal(action.play, false);
});

test('without a lead-in there is no warm-up', () => {
  const { action } = run([[{ currentTime: 119 }, { currentTime: 0 }, 0]]);
  assert.equal(action.activeRange, null);
});

test('audio becomes audible at the range start', () => {
  assert.equal(run([[{ currentTime: 119.999 }, { currentTime: 119.999 }, 0]], LEAD).action.audible, true);
  assert.equal(run([[{ currentTime: 119.995 }, { currentTime: 119.995 }, 0]], LEAD).action.audible, false);
  assert.equal(run([[{ currentTime: 130 }, { currentTime: 130 }, 0]], LEAD).action.audible, true);
  assert.equal(run([[{ currentTime: 50 }, { currentTime: 0 }, 0]], LEAD).action.audible, false);
});

test('during warm-up a small drift is eased out with the playback rate', () => {
  const behind = run([[{ currentTime: 118.5 }, { currentTime: 118.44 }, 0]], LEAD).action;
  assert.equal(behind.seekTo, null);
  assert.equal(behind.playbackRate, 1.05);
  const ahead = run([[{ currentTime: 118.5, playbackRate: 2 }, { currentTime: 118.51 }, 0]], LEAD).action;
  assert.ok(Math.abs(ahead.playbackRate - 1.96) < 1e-9);
  const aligned = run([[{ currentTime: 118.5 }, { currentTime: 118.497 }, 0]], LEAD).action;
  assert.equal(aligned.playbackRate, 1);
});

test('an audible range never changes the rate for small drift', () => {
  const { action } = run([[{ currentTime: 130 }, { currentTime: 129.94 }, 0]], LEAD);
  assert.equal(action.playbackRate, 1);
  assert.equal(action.seekTo, null);
});
