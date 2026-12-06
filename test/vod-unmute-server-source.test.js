const assert = require('node:assert/strict');
const test = require('node:test');

const {
  parseServerChannels,
  parseServerRecording,
  segmentNumber,
  buildServerRanges,
  withKey,
} = require('../dist-types/features/vod-unmute/server-source.js');

const BACKEND = 'https://svagaplus.com';
const BASE = 'https://svagaplus.com/api/v3/vod-segments/42/audio_only/';

function recording(audio) {
  return { success: true, data: { vod_id: 42, format: 'mp4', renditions: {}, audio, expires: 1700000000, key: 'abc' } };
}

const AUDIO = { init: 'init.mp4', time_base: 66.066, segments: [5, 6, 9], lead_in: [4, 8] };

function playlist(muted = [5, 6, 9]) {
  return {
    baseUrl: 'https://cdn/x/',
    initUri: 'init.mp4',
    renditions: [],
    segments: Array.from({ length: 12 }, (_, i) => {
      const isMuted = muted.includes(i);
      return { name: isMuted ? `${i}-muted.ts` : `${i}.ts`, start: i * 10, duration: 10, muted: isMuted };
    }),
  };
}

test('parseServerRecording builds the audio descriptor', () => {
  assert.deepEqual(parseServerRecording(recording(AUDIO), '42', BACKEND), {
    baseUrl: BASE,
    query: 'e=1700000000&k=abc',
    init: 'init.mp4',
    timeBase: 66.066,
    segments: [5, 6, 9],
    leadIn: [4, 8],
    expires: 1700000000,
  });
});

test('parseServerRecording rejects missing audio and unsafe init', () => {
  assert.equal(parseServerRecording(recording(null), '42', BACKEND), null);
  assert.equal(parseServerRecording(recording({ ...AUDIO, init: '../x.mp4' }), '42', BACKEND), null);
  assert.equal(parseServerRecording(recording({ ...AUDIO, segments: 'x' }), '42', BACKEND), null);
});

test('parseServerRecording encodes the key and accepts null time_base', () => {
  const json = recording({ ...AUDIO, time_base: null });
  json.data.key = 'a b&c';
  const audio = parseServerRecording(json, '42', BACKEND);
  assert.equal(audio.query, 'e=1700000000&k=a%20b%26c');
  assert.equal(audio.timeBase, null);
});

test('parseServerChannels skips unknown modes and malformed items, normalizes ids', () => {
  const json = {
    success: true,
    data: {
      items: [
        { login: 'a', twitch_channel_id: '1', vod: 'everyone', ready_vods: [1, '2'] },
        { login: 'b', twitch_channel_id: '2', vod: 'nobody', ready_vods: ['3'] },
        { login: 'c', twitch_channel_id: '3', vod: 'subscribers', ready_vods: ['4'] },
        { login: 'd', vod: 'everyone' },
        null,
      ],
    },
  };
  assert.deepEqual(parseServerChannels(json), [
    { login: 'a', mode: 'everyone', readyVods: ['1', '2'] },
    { login: 'c', mode: 'subscribers', readyVods: ['4'] },
  ]);
  assert.equal(parseServerChannels({ success: false }), null);
  assert.equal(parseServerChannels({ success: true, data: {} }), null);
});

test('segmentNumber reads the number from playlist names', () => {
  assert.equal(segmentNumber('12.ts'), 12);
  assert.equal(segmentNumber('12-muted.ts'), 12);
  assert.equal(segmentNumber('12.mp4'), 12);
  assert.equal(segmentNumber('12-unmuted.mp4'), 12);
  assert.equal(segmentNumber('init.mp4'), null);
  assert.equal(segmentNumber('1234567.ts'), null);
});

test('buildServerRanges groups consecutive numbers and adds the lead-in', () => {
  const audio = parseServerRecording(recording(AUDIO), '42', BACKEND);
  const ranges = buildServerRanges(playlist(), audio, new Set(), 66.066);
  assert.equal(ranges.length, 2);
  assert.deepEqual(
    { start: ranges[0].start, end: ranges[0].end, playFrom: ranges[0].playFrom, leadIn: ranges[0].leadIn },
    { start: 50, end: 70, playFrom: 40, leadIn: true },
  );
  assert.deepEqual(
    ranges[0].segments.map((s) => s.url),
    [`${BASE}4.mp4?e=1700000000&k=abc`, `${BASE}5.mp4?e=1700000000&k=abc`, `${BASE}6.mp4?e=1700000000&k=abc`],
  );
  assert.deepEqual(ranges[0].segments.map((s) => s.start), [40, 50, 60]);
  assert.deepEqual(
    { start: ranges[1].start, end: ranges[1].end, playFrom: ranges[1].playFrom, leadIn: ranges[1].leadIn },
    { start: 90, end: 100, playFrom: 80, leadIn: true },
  );
  for (const range of ranges) {
    assert.equal(range.source, 'server');
    assert.equal(range.timeBase, 66.066);
    assert.equal(range.initUrl, `${BASE}init.mp4?e=1700000000&k=abc`);
  }
});

test('buildServerRanges drops covered numbers and the lead-in they would need', () => {
  const audio = parseServerRecording(recording(AUDIO), '42', BACKEND);
  const [first] = buildServerRanges(playlist(), audio, new Set([5]), null);
  assert.equal(first.start, 60);
  assert.equal(first.leadIn, false);
  assert.equal(first.playFrom, 60);
  assert.deepEqual(first.segments.map((s) => s.url), [`${BASE}6.mp4?e=1700000000&k=abc`]);
  assert.equal(first.timeBase, null);
});

test('buildServerRanges ignores numbers missing from the playlist', () => {
  const audio = parseServerRecording(recording({ ...AUDIO, segments: [5, 99] }), '42', BACKEND);
  const ranges = buildServerRanges(playlist(), audio, new Set(), null);
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].start, 50);
});

test('buildServerRanges skips numbers Twitch no longer mutes, an unmuted lead-in stays', () => {
  const audio = parseServerRecording(recording(AUDIO), '42', BACKEND);
  const ranges = buildServerRanges(playlist([6, 9]), audio, new Set(), null);
  assert.deepEqual(ranges.map((r) => [r.start, r.end, r.leadIn]), [[60, 70, false], [90, 100, true]]);
  assert.deepEqual(ranges[1].segments.map((s) => s.url), [`${BASE}8.mp4?e=1700000000&k=abc`, `${BASE}9.mp4?e=1700000000&k=abc`]);
  assert.deepEqual(buildServerRanges(playlist([]), audio, new Set(), null), []);
});

test('withKey swaps the query on server ranges only', () => {
  const audio = parseServerRecording(recording(AUDIO), '42', BACKEND);
  const server = buildServerRanges(playlist(), audio, new Set(), null);
  const cdn = {
    start: 0, end: 10, playFrom: 0, leadIn: false, timeBase: null, source: 'cdn',
    initUrl: 'https://cdn/x/init.mp4?a=1', segments: [{ url: 'https://cdn/x/0.mp4?a=1', start: 0, duration: 10 }],
  };
  withKey([...server, cdn], { ...audio, query: 'e=2&k=new' });
  for (const range of server) {
    assert.equal(range.initUrl, `${BASE}init.mp4?e=2&k=new`);
    for (const segment of range.segments) assert.match(segment.url, /\.mp4\?e=2&k=new$/);
  }
  assert.equal(cdn.initUrl, 'https://cdn/x/init.mp4?a=1');
  assert.equal(cdn.segments[0].url, 'https://cdn/x/0.mp4?a=1');
});
