const assert = require('node:assert/strict');
const test = require('node:test');

const { startVodSession, PRELOAD_SEC, TICK_MS } = require('../dist-types/features/vod-unmute/session.js');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function playlist(ranges) {
  const segments = [];
  for (let i = 0; i < 60; i++) {
    const start = i * 10;
    segments.push({ name: ranges.some(([a, b]) => start >= a && start < b) ? `${i}-muted.mp4` : `${i}.mp4`, start, duration: 10, muted: ranges.some(([a, b]) => start >= a && start < b) });
  }
  return { baseUrl: 'https://cdn.test/a/', initUri: 'init-0.mp4', segments };
}

function fakeVideo(patch = {}) {
  return {
    currentTime: 0,
    paused: false,
    readyState: 4,
    playbackRate: 1,
    volume: 1,
    muted: false,
    listeners: new Map(),
    addEventListener(name, fn) { this.listeners.set(name, fn); },
    removeEventListener(name) { this.listeners.delete(name); },
    ...patch,
  };
}

function setup({ mute = [[120, 150]], playlistValue, reachable = () => true, loadResult = true, video = fakeVideo(), vodId = () => '42' } = {}) {
  const calls = { players: [], seekbars: [], intervals: [], cleared: 0, loads: [] };
  let resolveMute;
  const deps = {
    fetchMuteInfo: () => new Promise((resolve) => { resolveMute = resolve; }),
    fetchAudioPlaylist: async () => (playlistValue === undefined ? playlist(mute) : playlistValue),
    isReachable: async (url) => reachable(url),
    createPlayer: () => {
      const element = {
        currentTime: 0,
        paused: true,
        readyState: 4,
        playbackRate: 1,
        volume: 1,
        muted: false,
        played: 0,
        play() { this.paused = false; this.played++; return Promise.resolve(); },
        pause() { this.paused = true; },
      };
      const player = {
        element,
        loaded: null,
        disposed: false,
        load(range, fromTime) {
          calls.loads.push({ range, fromTime });
          const result = typeof loadResult === 'function' ? loadResult(calls.loads.length) : loadResult;
          player.loaded = result === true ? range : result === false ? null : player.loaded;
          return Promise.resolve(result);
        },
        dispose() { player.disposed = true; },
      };
      calls.players.push(player);
      return player;
    },
    renderSeekbar: (_doc, length, ranges) => {
      const overlay = { length, ranges, updates: [], disposed: false, update(next) { overlay.updates.push(next); overlay.ranges = next; }, dispose() { overlay.disposed = true; } };
      calls.seekbars.push(overlay);
      return overlay;
    },
    findVideo: () => video,
    setInterval: (fn, ms) => { calls.intervals.push({ fn, ms }); return calls.intervals.length; },
    clearInterval: () => { calls.cleared++; },
    now: () => 0,
    document: {},
    currentVodId: vodId,
  };
  const session = startVodSession('42', deps);
  const answer = (value) => resolveMute(value);
  return { session, calls, answer, video, tick: () => calls.intervals[0].fn() };
}

const muteInfo = (ranges) => ({ lengthSeconds: 600, ranges: ranges.map(([a, b]) => ({ offset: a, duration: b - a })) });

test('no mute ranges: no player, no seekbar, no timer', async () => {
  const s = setup();
  s.answer({ lengthSeconds: 600, ranges: [] });
  await s.session.ready;
  assert.equal(s.calls.players.length, 0);
  assert.equal(s.calls.seekbars.length, 0);
  assert.equal(s.calls.intervals.length, 0);
});

test('TS playlist (no init): nothing is created', async () => {
  const s = setup({ playlistValue: { ...playlist([[120, 150]]), initUri: null } });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.equal(s.calls.players.length, 0);
  assert.equal(s.calls.seekbars.length, 0);
});

test('token failure (fetchAudioPlaylist returns null): nothing is created, no throw', async () => {
  const s = setup({ playlistValue: null });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.equal(s.calls.players.length, 0);
  assert.equal(s.calls.intervals.length, 0);
});

test('unreachable first segment drops that range only', async () => {
  const s = setup({ mute: [[120, 150], [300, 330]], reachable: (url) => !url.endsWith('/30-unmuted.mp4') });
  s.answer(muteInfo([[120, 150], [300, 330]]));
  await s.session.ready;
  assert.deepEqual(s.calls.seekbars[0].ranges.map((r) => [r.start, r.end]), [[120, 150]]);
  assert.equal(s.calls.seekbars[0].length, 600);
  assert.equal(s.calls.intervals[0].ms, TICK_MS);
});

test('preloads the next range 20 s ahead', async () => {
  assert.equal(PRELOAD_SEC, 20);
  const s = setup({ video: fakeVideo({ currentTime: 95 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  assert.equal(s.calls.loads.length, 0);
  s.video.currentTime = 105;
  s.tick();
  assert.equal(s.calls.loads.length, 1);
  assert.equal(s.calls.loads[0].range.start, 120);
  assert.equal(s.calls.loads[0].fromTime, 120);
});

test('failed load removes the range from the seekbar', async () => {
  const s = setup({ loadResult: false, video: fakeVideo({ currentTime: 130 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  assert.deepEqual(s.calls.seekbars[0].ranges, []);
});

test('superseded load (null) keeps the range', async () => {
  const s = setup({ loadResult: null, video: fakeVideo({ currentTime: 130 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  assert.equal(s.calls.seekbars[0].ranges.length, 1);
});

test('inside a loaded range the tick applies decideSync to the audio element', async () => {
  const s = setup({ video: fakeVideo({ currentTime: 130, volume: 0.4, muted: true, playbackRate: 1.5 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  const element = s.calls.players[0].element;
  element.currentTime = 129;
  s.tick();
  assert.equal(element.currentTime, 130);
  assert.equal(element.played, 1);
  assert.equal(element.volume, 0.4);
  assert.equal(element.muted, true);
  assert.equal(element.playbackRate, 1.5);
});

test('video events run a tick right away', async () => {
  const s = setup({ video: fakeVideo({ currentTime: 130 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  s.tick();
  const element = s.calls.players[0].element;
  assert.equal(element.paused, false);
  s.video.paused = true;
  s.video.listeners.get('pause')();
  assert.equal(element.paused, true);
});

test('dispose before ready ignores late responses', async () => {
  const s = setup();
  s.session.dispose();
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.equal(s.calls.players.length, 0);
  assert.equal(s.calls.seekbars.length, 0);
  assert.equal(s.calls.intervals.length, 0);
});

test('dispose stops the timer and removes player and seekbar', async () => {
  const s = setup({ video: fakeVideo({ currentTime: 130 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  s.session.dispose();
  assert.equal(s.calls.cleared, 1);
  assert.equal(s.calls.players[0].disposed, true);
  assert.equal(s.calls.seekbars[0].disposed, true);
  assert.equal(s.video.listeners.size, 0);
});

test('a loaded range is topped up from the current time on every tick', async () => {
  const s = setup({ video: fakeVideo({ currentTime: 125 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  s.video.currentTime = 140;
  s.tick();
  assert.equal(s.calls.loads.length, 2);
  assert.equal(s.calls.loads[1].fromTime, 140);
});

test('a range whose background loading later fails is dropped', async () => {
  const s = setup({ loadResult: (n) => n === 1, video: fakeVideo({ currentTime: 125 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  assert.equal(s.calls.seekbars[0].ranges.length, 1);
  s.tick();
  await flush();
  assert.deepEqual(s.calls.seekbars[0].ranges, []);
});

test('ticks stay silent once the page shows another VOD', async () => {
  let current = '42';
  const s = setup({ video: fakeVideo({ currentTime: 130 }), vodId: () => current });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  s.tick();
  const element = s.calls.players[0].element;
  assert.equal(element.paused, false);
  current = '99';
  const loadsBefore = s.calls.loads.length;
  s.tick();
  assert.equal(element.paused, true);
  assert.equal(s.calls.loads.length, loadsBefore);
});
