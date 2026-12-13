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
    duration: 600,
    seeking: false,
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

function setup({ mute = [[120, 150]], playlistValue, reachable = () => true, timeBase = 62, loadResult = true, video = fakeVideo(), vodId = () => '42', exists = () => true, redirectOk = true, now = () => 0, serverAudio = { enabled: false, offered: true }, channels = null, recording = null, options } = {}) {
  const calls = { players: [], seekbars: [], notices: [], intervals: [], timeouts: [], cleared: 0, clearedTimeouts: 0, loads: [], decodeTimes: [], checks: [], redirects: [], redirectClears: 0, channelRequests: 0, recordings: [], offers: [], answers: [] };
  let resolveMute;
  const deps = {
    fetchMuteInfo: () => new Promise((resolve) => { resolveMute = resolve; }),
    fetchAudioPlaylist: async () => (playlistValue === undefined ? playlist(mute) : playlistValue),
    probeSegment: async (initUrl, url) => {
      calls.decodeTimes.push({ initUrl, url });
      if (url.endsWith('/0.mp4')) return { time: timeBase };
      if (!reachable(url)) return null;
      return { time: timeBase === null ? null : 62 + Number(url.match(/\/(\d+)[^/]*$/)[1]) * 10 + 0.02 };
    },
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
    renderNotice: (_doc, text) => {
      const notice = { text, disposed: false, update(next) { notice.text = next; }, dispose() { notice.disposed = true; } };
      calls.notices.push(notice);
      return notice;
    },
    segmentsExist: async (urls) => {
      calls.checks.push(urls);
      return urls.every(exists);
    },
    installRedirect: async (request) => {
      calls.redirects.push(request);
      return redirectOk;
    },
    clearRedirect: () => { calls.redirectClears++; },
    findVideo: () => video,
    setTimeout: (fn, ms) => { calls.timeouts.push({ fn, ms }); return calls.timeouts.length; },
    clearTimeout: () => { calls.clearedTimeouts++; },
    setInterval: (fn, ms) => { calls.intervals.push({ fn, ms }); return calls.intervals.length; },
    clearInterval: () => { calls.cleared++; },
    now,
    document: {},
    currentVodId: vodId,
    serverAudio,
    serverChannels: async () => {
      calls.channelRequests++;
      return typeof channels === 'function' ? channels() : channels;
    },
    serverRecording: async (id) => {
      calls.recordings.push(id);
      return typeof recording === 'function' ? recording(calls.recordings.length) : recording;
    },
    renderOffer: (_doc, handlers) => {
      const offer = { handlers, disposed: false, dispose() { offer.disposed = true; } };
      calls.offers.push(offer);
      handlers.onShown();
      return offer;
    },
    answerOffer: (action) => { calls.answers.push(action); },
  };
  const session = startVodSession('42', deps, options);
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
  assert.deepEqual(s.calls.seekbars[0].ranges.map((r) => [Math.round(r.start), r.end]), [[120, 150]]);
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
  assert.equal(s.calls.loads[0].range.playFrom, 110);
  assert.equal(s.calls.loads[0].fromTime, 110);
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
  const s = setup({ video: fakeVideo({ currentTime: 130, volume: 0.4, playbackRate: 1.5 }) });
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
  assert.equal(element.playbackRate, 1.5);
});

test('a muted or silent video leaves the audio element on a tiny volume, never muted or zero', async () => {
  const s = setup({ video: fakeVideo({ currentTime: 130, volume: 0.4, muted: true }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  const element = s.calls.players[0].element;
  s.tick();
  assert.equal(element.muted, false);
  assert.equal(element.volume, 0.0001);
  s.video.muted = false;
  s.video.volume = 0;
  s.tick();
  assert.equal(element.volume, 0.0001);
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

test('the audio plays silently before the range and a timer unmutes it on the boundary', async () => {
  const s = setup({ video: fakeVideo({ currentTime: 119, volume: 0.7 }) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.tick();
  await flush();
  const element = s.calls.players[0].element;
  s.video.currentTime = 119.85;
  element.currentTime = 119.85;
  s.tick();
  assert.equal(element.paused, false);
  assert.equal(element.volume, 0.0001);
  assert.equal(s.calls.timeouts.length, 1);
  assert.equal(s.calls.timeouts[0].ms, 168);
  s.video.currentTime = 120.03;
  element.currentTime = 120.03;
  s.calls.timeouts[0].fn();
  assert.equal(element.volume, 0.7);
});

test('the notice tells how many ranges come back and follows drops', async () => {
  const s = setup({ mute: [[120, 150], [300, 330]], loadResult: false, video: fakeVideo({ currentTime: 125 }) });
  s.answer(muteInfo([[120, 150], [300, 330], [500, 530]]));
  await s.session.ready;
  assert.equal(s.calls.notices[0].text, 'попробует вернуть звук в 2 из 3 заглушённых фрагментов (если конечно мы их найдём на серверах). Размученные сегменты помечены зелёным на таймлайне.');
  s.tick();
  await flush();
  assert.equal(s.calls.notices[0].text, 'попробует вернуть звук в 1 из 3 заглушённых фрагментов (если конечно мы их найдём на серверах). Размученные сегменты помечены зелёным на таймлайне.');
  s.session.dispose();
  assert.equal(s.calls.notices[0].disposed, true);
});

test('the notice drops the count when every range comes back', async () => {
  const s = setup();
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.equal(s.calls.notices[0].text, 'попробует вернуть звук в заглушённых фрагментах (если конечно мы их найдём на серверах). Размученные сегменты помечены зелёным на таймлайне.');
});

test('ranges take real start times from the segments and the VOD time base', async () => {
  const s = setup();
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.deepEqual(s.calls.decodeTimes.map((c) => c.url), ['https://cdn.test/a/0.mp4', 'https://cdn.test/a/12-unmuted.mp4']);
  assert.equal(s.calls.decodeTimes[0].initUrl, 'https://cdn.test/a/init-0.mp4');
  s.video.currentTime = 125;
  s.tick();
  const range = s.calls.loads[0].range;
  assert.equal(range.timeBase, 62);
  assert.ok(Math.abs(range.start - 120.02) < 1e-9);
});

test('without a time base the ranges keep playlist times', async () => {
  const s = setup({ timeBase: null });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  s.video.currentTime = 125;
  s.tick();
  const range = s.calls.loads[0].range;
  assert.equal(range.timeBase, null);
  assert.equal(range.start, 120);
});


const cdnPlaylist = (ranges) => ({ ...playlist(ranges), baseUrl: 'https://cdn.test/vod_1/audio_only/', renditions: ['chunked', 'audio_only'] });
const buffered = (spans) => ({ length: spans.length, start: (i) => spans[i][0], end: (i) => spans[i][1] });

test('checked ranges are redirected and need no overlay player', async () => {
  const s = setup({ playlistValue: cdnPlaylist([[120, 150]]) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.deepEqual(s.calls.redirects, [{ host: 'cdn.test', vodPath: 'vod_1', numbers: ['12', '13', '14'] }]);
  assert.ok(s.calls.checks[0].includes('https://cdn.test/vod_1/chunked/14-unmuted.mp4'));
  assert.equal(s.calls.players.length, 0);
  assert.equal(s.calls.intervals.length, 0);
  assert.equal(s.calls.seekbars[0].ranges.length, 1);
  assert.equal(s.calls.notices.length, 1);
  s.session.dispose();
  assert.equal(s.calls.redirectClears, 1);
});

test('a range the player may already have buffered stays on the overlay', async () => {
  const video = fakeVideo({ currentTime: 100, buffered: buffered([[100, 115]]) });
  const s = setup({ playlistValue: cdnPlaylist([[120, 150], [300, 330]]), video });
  s.answer(muteInfo([[120, 150], [300, 330]]));
  await s.session.ready;
  assert.deepEqual(s.calls.redirects[0].numbers, ['30', '31', '32']);
  assert.equal(s.calls.players.length, 1);
  assert.equal(s.calls.seekbars[0].ranges.length, 2);
  s.video.currentTime = 110;
  s.tick();
  assert.equal(Math.round(s.calls.loads[0].range.start), 120);
});

test('after an SPA switch the buffer is read only once the player shows this VOD', async () => {
  const video = fakeVideo({ duration: 20420, currentTime: 13857, buffered: buffered([[13828, 13890]]) });
  const s = setup({ playlistValue: cdnPlaylist([[120, 150], [300, 330]]), video });
  s.answer(muteInfo([[120, 150], [300, 330]]));
  for (let i = 0; i < 10; i++) await flush();
  assert.equal(s.calls.redirects.length, 0);
  Object.assign(video, { duration: NaN, currentTime: 0, readyState: 0, buffered: buffered([]) });
  s.calls.timeouts.at(-1).fn();
  await flush();
  assert.equal(s.calls.redirects.length, 0);
  Object.assign(video, { duration: 600, currentTime: 125, readyState: 4, buffered: buffered([[120, 131]]) });
  s.calls.timeouts.at(-1).fn();
  await s.session.ready;
  assert.deepEqual(s.calls.redirects[0].numbers, ['30', '31', '32']);
  assert.equal(s.calls.players.length, 1);
});

test('a player that never shows this VOD leaves every range on the overlay', async () => {
  let clock = 0;
  const video = fakeVideo({ duration: 20420 });
  const s = setup({ playlistValue: cdnPlaylist([[120, 150]]), video, now: () => clock });
  s.answer(muteInfo([[120, 150]]));
  for (let i = 0; i < 10; i++) await flush();
  clock = 60_000;
  s.calls.timeouts.at(-1).fn();
  await s.session.ready;
  assert.equal(s.calls.redirects.length, 0);
  assert.equal(s.calls.players.length, 1);
  assert.equal(s.calls.seekbars[0].ranges.length, 1);
});

test('a missing segment in any rendition keeps the range on the overlay', async () => {
  const s = setup({ playlistValue: cdnPlaylist([[120, 150]]), exists: (url) => !url.includes('/chunked/') });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.equal(s.calls.redirects.length, 0);
  assert.equal(s.calls.players.length, 1);
  s.session.dispose();
  assert.equal(s.calls.redirectClears, 0);
});

test('when the redirect cannot be installed every range uses the overlay', async () => {
  const s = setup({ playlistValue: cdnPlaylist([[120, 150]]), redirectOk: false });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.equal(s.calls.redirects.length, 1);
  assert.equal(s.calls.players.length, 1);
  assert.equal(s.calls.seekbars[0].ranges.length, 1);
});

test('a playlist without video renditions is never redirected', async () => {
  const s = setup({ playlistValue: { ...cdnPlaylist([[120, 150]]), renditions: ['audio_only'] } });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.equal(s.calls.checks.length, 0);
  assert.equal(s.calls.players.length, 1);
});


const tsPlaylist = (ranges) => {
  const value = playlist(ranges);
  return { ...value, initUri: null, segments: value.segments.map((segment) => ({ ...segment, name: segment.name.replace('.mp4', '.ts') })) };
};
const recordingOf = (segments, { key = 'k1', expires = 1000, leadIn = [], timeBase = 62 } = {}) => ({
  baseUrl: 'https://srv.test/api/v3/vod-segments/42/audio_only/',
  query: `e=${expires}&k=${key}`,
  init: 'init.mp4',
  timeBase,
  segments,
  leadIn,
  expires,
});
const channelsOf = (patch = {}, signedIn = false) => ({ channels: [{ login: 'streamer', mode: 'everyone', readyVods: ['42'], ...patch }], signedIn });
const owned = (info) => ({ ...info, owner: 'streamer' });
const ENABLED = { enabled: true, offered: true };
const NOT_OFFERED = { enabled: false, offered: false };
const spans = (overlay) => overlay.ranges.map((r) => [Math.round(r.start), r.end, r.source]);

test('server ranges play through the overlay on a TS VOD', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: ENABLED, channels: channelsOf(), recording: recordingOf([12, 13, 14]) });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.deepEqual(s.calls.recordings, ['42']);
  assert.equal(s.calls.players.length, 1);
  assert.deepEqual(s.calls.redirects, []);
  assert.deepEqual(spans(s.calls.seekbars[0]), [[120, 150, 'server']]);
  assert.match(s.calls.notices[0].text, /или голубым, если звук получен с сервера СВАГА\+\)/);
  assert.deepEqual(s.calls.decodeTimes.map((c) => c.url), ['https://srv.test/api/v3/vod-segments/42/audio_only/12.mp4?e=1000&k=k1']);
  s.video.currentTime = 125;
  s.tick();
  const range = s.calls.loads[0].range;
  assert.equal(range.initUrl, 'https://srv.test/api/v3/vod-segments/42/audio_only/init.mp4?e=1000&k=k1');
  assert.ok(Math.abs(range.start - 120.02) < 1e-9);
});

test('server skips numbers the CDN restored', async () => {
  const s = setup({
    reachable: (url) => !url.endsWith('/14-unmuted.mp4'),
    serverAudio: ENABLED,
    channels: channelsOf(),
    recording: recordingOf([12, 13, 14]),
  });
  s.answer(owned(muteInfo([[120, 140], [140, 150]])));
  await s.session.ready;
  assert.deepEqual(spans(s.calls.seekbars[0]), [[120, 140, 'cdn'], [140, 150, 'server']]);
  s.video.currentTime = 145;
  s.tick();
  assert.deepEqual(s.calls.loads[0].range.segments.map((seg) => seg.url), ['https://srv.test/api/v3/vod-segments/42/audio_only/14.mp4?e=1000&k=k1']);
});

test('server ranges are never redirected and sort with the CDN ones', async () => {
  const s = setup({
    playlistValue: cdnPlaylist([[120, 150], [300, 330]]),
    reachable: (url) => !url.endsWith('/12-unmuted.mp4'),
    serverAudio: ENABLED,
    channels: channelsOf(),
    recording: recordingOf([12, 13, 14, 30, 31, 32]),
  });
  s.answer(owned(muteInfo([[120, 150], [300, 330]])));
  await s.session.ready;
  assert.deepEqual(s.calls.redirects.map((r) => r.numbers), [['30', '31', '32']]);
  assert.deepEqual(spans(s.calls.seekbars[0]), [[120, 150, 'server'], [300, 330, 'cdn']]);
  assert.equal(s.calls.players.length, 1);
});

test('no offer and no recording request for a subscribers channel without sign-in', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: channelsOf({ mode: 'subscribers' }, false) });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.equal(s.calls.channelRequests, 1);
  assert.equal(s.calls.offers.length, 0);
  assert.deepEqual(s.calls.recordings, []);
});

test('offer shows once conditions hold and answers through answerOffer', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: channelsOf({ mode: 'subscribers' }, true) });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.equal(s.calls.offers.length, 1);
  assert.deepEqual(s.calls.recordings, []);
  s.calls.offers[0].handlers.onDismiss();
  assert.deepEqual(s.calls.answers, ['shown', 'dismiss']);
  assert.equal(s.calls.offers[0].disposed, true);
});

test('the offer answers enable and leaves the restart to the caller', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: channelsOf() });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  s.calls.offers[0].handlers.onEnable();
  await flush();
  assert.deepEqual(s.calls.answers, ['shown', 'enable']);
  assert.equal(s.calls.offers[0].disposed, true);
  assert.deepEqual(s.calls.recordings, []);
});

test('no offer when the VOD is not ready on the server or the CDN restored every muted number', async () => {
  const notReady = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: channelsOf({ readyVods: ['7'] }) });
  notReady.answer(owned(muteInfo([[120, 150]])));
  await notReady.session.ready;
  assert.equal(notReady.calls.offers.length, 0);
  const restored = setup({ serverAudio: NOT_OFFERED, channels: channelsOf() });
  restored.answer(owned(muteInfo([[120, 150]])));
  await restored.session.ready;
  assert.equal(restored.calls.offers.length, 0);
});

test('nothing goes to the server once the offer was answered and the setting is off', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), channels: channelsOf(), recording: recordingOf([12, 13, 14]) });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.equal(s.calls.channelRequests, 0);
  assert.deepEqual(s.calls.recordings, []);
  assert.equal(s.calls.offers.length, 0);
});

test('a VOD without an owner login asks the server nothing', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: ENABLED, channels: channelsOf(), recording: recordingOf([12, 13, 14]) });
  s.answer(muteInfo([[120, 150]]));
  await s.session.ready;
  assert.equal(s.calls.channelRequests, 0);
  assert.deepEqual(s.calls.recordings, []);
});

test('403 from the server leaves the CDN part working', async () => {
  const s = setup({ serverAudio: ENABLED, channels: channelsOf(), recording: null });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.deepEqual(s.calls.recordings, ['42']);
  assert.deepEqual(spans(s.calls.seekbars[0]), [[120, 150, 'cdn']]);
  assert.equal(s.calls.players.length, 1);
  assert.doesNotMatch(s.calls.notices[0].text, /Свага\+/);
});

test('a rejecting server channel fetch leaves the CDN part working', async () => {
  const s = setup({ serverAudio: ENABLED, channels: () => { throw new Error('boom'); } });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.deepEqual(spans(s.calls.seekbars[0]), [[120, 150, 'cdn']]);
  assert.equal(s.calls.players.length, 1);
});

test('an unreachable server segment drops that range', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), reachable: (url) => !url.includes('srv.test'), serverAudio: ENABLED, channels: channelsOf(), recording: recordingOf([12, 13, 14]) });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.equal(s.calls.seekbars.length, 0);
  assert.equal(s.calls.players.length, 0);
});

test('key refresh rewrites urls before expiry', async () => {
  const s = setup({
    playlistValue: tsPlaylist([[120, 150]]),
    serverAudio: ENABLED,
    channels: channelsOf(),
    recording: (n) => (n === 1 ? recordingOf([12, 13, 14]) : recordingOf([12, 13, 14], { key: 'k2', expires: 2000 })),
    now: () => 100_000,
  });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  const refresh = s.calls.timeouts.find((t) => t.ms === 840_000);
  assert.ok(refresh);
  refresh.fn();
  await flush();
  assert.deepEqual(s.calls.recordings, ['42', '42']);
  s.video.currentTime = 125;
  s.tick();
  const range = s.calls.loads[0].range;
  assert.equal(range.initUrl, 'https://srv.test/api/v3/vod-segments/42/audio_only/init.mp4?e=2000&k=k2');
  assert.ok(range.segments.every((seg) => seg.url.endsWith('?e=2000&k=k2')));
  assert.ok(s.calls.timeouts.some((t) => t.ms === 1_840_000));
});

test('a failed key refresh is retried once after a minute, then refreshing stops with the old urls', async () => {
  const s = setup({
    playlistValue: tsPlaylist([[120, 150]]),
    serverAudio: ENABLED,
    channels: channelsOf(),
    recording: (n) => (n === 1 ? recordingOf([12, 13, 14]) : null),
  });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  const before = s.calls.timeouts.length;
  s.calls.timeouts.find((t) => t.ms === 940_000).fn();
  await flush();
  assert.equal(s.calls.timeouts.length, before + 1);
  assert.equal(s.calls.timeouts.at(-1).ms, 60_000);
  s.calls.timeouts.at(-1).fn();
  await flush();
  assert.deepEqual(s.calls.recordings, ['42', '42', '42']);
  assert.equal(s.calls.timeouts.length, before + 1);
  s.video.currentTime = 125;
  s.tick();
  assert.ok(s.calls.loads[0].range.segments.every((seg) => seg.url.endsWith('?e=1000&k=k1')));
});

test('dispose clears the key timer and removes the offer', async () => {
  const keyed = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: ENABLED, channels: channelsOf(), recording: recordingOf([12, 13, 14]) });
  keyed.answer(owned(muteInfo([[120, 150]])));
  await keyed.session.ready;
  const cleared = keyed.calls.clearedTimeouts;
  keyed.session.dispose();
  assert.ok(keyed.calls.clearedTimeouts > cleared);
  const offered = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: channelsOf() });
  offered.answer(owned(muteInfo([[120, 150]])));
  await offered.session.ready;
  offered.session.dispose();
  assert.equal(offered.calls.offers[0].disposed, true);
  assert.deepEqual(offered.calls.answers, ['shown']);
});

test('a reply after dispose draws nothing', async () => {
  let release;
  const s = setup({
    playlistValue: tsPlaylist([[120, 150]]),
    serverAudio: ENABLED,
    channels: channelsOf(),
    recording: () => new Promise((resolve) => { release = resolve; }),
  });
  s.answer(owned(muteInfo([[120, 150]])));
  for (let i = 0; i < 10; i++) await flush();
  s.session.dispose();
  release(recordingOf([12, 13, 14]));
  await s.session.ready;
  assert.equal(s.calls.seekbars.length, 0);
  assert.equal(s.calls.players.length, 0);
  assert.equal(s.calls.notices.length, 0);
  assert.equal(s.calls.timeouts.length, 0);

  let releaseChannels;
  const o = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: () => new Promise((resolve) => { releaseChannels = resolve; }) });
  o.answer(owned(muteInfo([[120, 150]])));
  for (let i = 0; i < 10; i++) await flush();
  o.session.dispose();
  releaseChannels(channelsOf());
  await o.session.ready;
  assert.equal(o.calls.offers.length, 0);
});

test('a key that already expired is refreshed after a minute, without a loop', async () => {
  const s = setup({
    playlistValue: tsPlaylist([[120, 150]]),
    serverAudio: ENABLED,
    channels: channelsOf(),
    recording: () => recordingOf([12, 13, 14], { expires: 10 }),
    now: () => 5_000_000,
  });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.deepEqual(s.calls.timeouts.map((t) => t.ms), [60_000]);
  assert.deepEqual(s.calls.recordings, ['42']);
  s.calls.timeouts[0].fn();
  await flush();
  assert.deepEqual(s.calls.recordings, ['42', '42']);
  assert.deepEqual(s.calls.timeouts.map((t) => t.ms), [60_000, 60_000]);
});

test('a far expiry stays within the setTimeout limit', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: ENABLED, channels: channelsOf(), recording: recordingOf([12, 13, 14], { expires: 1e10 }) });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.deepEqual(s.calls.timeouts.map((t) => t.ms), [2_147_483_647]);
});

test('no recording request for a subscribers channel without sign-in, the CDN part still works', async () => {
  const s = setup({ serverAudio: ENABLED, channels: channelsOf({ mode: 'subscribers' }, false), recording: recordingOf([12, 13, 14]) });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.equal(s.calls.channelRequests, 1);
  assert.deepEqual(s.calls.recordings, []);
  assert.deepEqual(spans(s.calls.seekbars[0]), [[120, 150, 'cdn']]);
  assert.equal(s.calls.players.length, 1);
});

test('a retried key refresh that succeeds rewrites the urls and schedules the next refresh', async () => {
  const s = setup({
    playlistValue: tsPlaylist([[120, 150]]),
    serverAudio: ENABLED,
    channels: channelsOf(),
    recording: (n) => (n === 1 ? recordingOf([12, 13, 14]) : n === 2 ? null : recordingOf([12, 13, 14], { key: 'k3', expires: 3000 })),
  });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  s.calls.timeouts.find((t) => t.ms === 940_000).fn();
  await flush();
  s.calls.timeouts.at(-1).fn();
  await flush();
  assert.equal(s.calls.timeouts.at(-1).ms, 2_940_000);
  s.video.currentTime = 125;
  s.tick();
  assert.ok(s.calls.loads[0].range.segments.every((seg) => seg.url.endsWith('?e=3000&k=k3')));
});

test('the offer reports itself shown once it renders', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: channelsOf() });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  assert.equal(s.calls.offers.length, 1);
  assert.deepEqual(s.calls.answers, ['shown']);
});

test('dismissOffer removes the offer without answering, and a late offer is not drawn', async () => {
  const s = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: channelsOf() });
  s.answer(owned(muteInfo([[120, 150]])));
  await s.session.ready;
  s.session.dismissOffer();
  assert.equal(s.calls.offers[0].disposed, true);
  assert.deepEqual(s.calls.answers, ['shown']);

  let release;
  const late = setup({ playlistValue: tsPlaylist([[120, 150]]), serverAudio: NOT_OFFERED, channels: () => new Promise((resolve) => { release = resolve; }) });
  late.answer(owned(muteInfo([[120, 150]])));
  for (let i = 0; i < 10; i++) await flush();
  late.session.dismissOffer();
  release(channelsOf());
  await late.session.ready;
  assert.equal(late.calls.offers.length, 0);
});

test('a same-VOD restart keeps the redirect and redirects a range already in the buffer again', async () => {
  const first = setup({ playlistValue: cdnPlaylist([[120, 150], [300, 330]]) });
  first.answer(muteInfo([[120, 150], [300, 330]]));
  await first.session.ready;
  assert.deepEqual(first.calls.redirects[0].numbers, ['12', '13', '14', '30', '31', '32']);
  const redirected = first.session.redirected();
  assert.deepEqual(redirected, ['12', '13', '14', '30', '31', '32']);
  first.session.dispose({ keepRedirect: true });
  assert.equal(first.calls.redirectClears, 0);

  const video = fakeVideo({ currentTime: 125, buffered: buffered([[110, 140]]) });
  const second = setup({ playlistValue: cdnPlaylist([[120, 150], [300, 330]]), video, options: { redirected } });
  second.answer(muteInfo([[120, 150], [300, 330]]));
  await second.session.ready;
  assert.deepEqual(second.calls.redirects[0].numbers, ['12', '13', '14', '30', '31', '32']);
  assert.ok(second.calls.checks.every((urls) => !urls.some((url) => url.includes('/12-unmuted'))));
  assert.equal(second.calls.players.length, 0);
  assert.equal(second.calls.seekbars[0].ranges.length, 2);
  second.session.dispose();
  assert.equal(second.calls.redirectClears, 1);
});

test('a carried range stays redirected even if the player never shows the VOD', async () => {
  let clock = 0;
  const video = fakeVideo({ duration: 20420 });
  const s = setup({ playlistValue: cdnPlaylist([[120, 150], [300, 330]]), video, now: () => clock, options: { redirected: ['12', '13', '14'] } });
  s.answer(muteInfo([[120, 150], [300, 330]]));
  for (let i = 0; i < 10; i++) await flush();
  clock = 60_000;
  s.calls.timeouts.at(-1).fn();
  await s.session.ready;
  assert.deepEqual(s.calls.redirects.map((r) => r.numbers), [['12', '13', '14']]);
  assert.equal(s.calls.players.length, 1);
  s.video.currentTime = 290;
  s.tick();
  assert.equal(Math.round(s.calls.loads[0].range.start), 300);
});

test('a carried redirect is cleared when nothing is left to redirect, and on dispose before prepare', async () => {
  const s = setup({ playlistValue: cdnPlaylist([[300, 330]]), video: fakeVideo({ currentTime: 290, buffered: buffered([[280, 300]]) }), options: { redirected: ['12', '13', '14'] } });
  s.answer(muteInfo([[300, 330]]));
  await s.session.ready;
  assert.equal(s.calls.redirects.length, 0);
  assert.equal(s.calls.redirectClears, 1);
  assert.deepEqual(s.session.redirected(), []);

  const early = setup({ options: { redirected: ['12'] } });
  early.session.dispose();
  assert.equal(early.calls.redirectClears, 1);
});
