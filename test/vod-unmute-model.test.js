const assert = require('node:assert/strict');
const test = require('node:test');

const {
  parseVodIdFromUrl,
  parseMuteInfo,
  pickAudioOnlyUrl,
  pickRenditions,
  parseMediaPlaylist,
  unmutedName,
  buildCdnRanges,
  parseTimescale,
  parseDecodeTime,
} = require('../dist-types/features/vod-unmute/model.js');

const PLAYLIST_URL = 'https://x.net/abc/audio_only/index-muted-Q.m3u8';

function mediaPlaylist(names, { init = 'init-0.mp4' } = {}) {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-TARGETDURATION:10',
    ...(init ? [`#EXT-X-MAP:URI="${init}"`] : []),
    ...names.flatMap((name) => ['#EXTINF:10.000,', name]),
    '#EXT-X-ENDLIST',
  ].join('\n');
}

function playlistOf(count, mutedFrom, mutedTo, options) {
  const names = Array.from({ length: count }, (_, i) => (i >= mutedFrom && i <= mutedTo ? `${i}-muted.mp4` : `${i}.mp4`));
  return parseMediaPlaylist(mediaPlaylist(names, options), PLAYLIST_URL);
}

test('parseVodIdFromUrl reads the id from twitch.tv/videos URLs only', () => {
  assert.equal(parseVodIdFromUrl('https://www.twitch.tv/videos/2941258490'), '2941258490');
  assert.equal(parseVodIdFromUrl('https://www.twitch.tv/videos/2941258490?t=1h2m3s'), '2941258490');
  assert.equal(parseVodIdFromUrl('https://m.twitch.tv/videos/123'), '123');
  assert.equal(parseVodIdFromUrl('https://www.twitch.tv/olesha'), null);
  assert.equal(parseVodIdFromUrl('https://www.twitch.tv/videos/abc'), null);
  assert.equal(parseVodIdFromUrl('https://example.com/videos/123'), null);
  assert.equal(parseVodIdFromUrl('not a url'), null);
});

test('parseMuteInfo returns length and mute ranges', () => {
  const response = { data: { video: { lengthSeconds: 15120, muteInfo: { mutedSegmentConnection: { nodes: [{ offset: 9720, duration: 180 }] } } } } };
  assert.deepEqual(parseMuteInfo(response), { lengthSeconds: 15120, ranges: [{ offset: 9720, duration: 180 }], owner: null });
});

test('parseMuteInfo reads the channel login of the owner', () => {
  const info = parseMuteInfo({ data: { video: { lengthSeconds: 100, owner: { login: 'streamer' }, muteInfo: null } } });
  assert.equal(info.owner, 'streamer');
  assert.equal(parseMuteInfo({ data: { video: { lengthSeconds: 100, owner: { login: 7 } } } }).owner, null);
  assert.equal(parseMuteInfo({ data: { video: { lengthSeconds: 100, owner: null } } }).owner, null);
});

test('parseMuteInfo treats missing muteInfo as no ranges', () => {
  assert.deepEqual(parseMuteInfo({ data: { video: { lengthSeconds: 100, muteInfo: null } } }), { lengthSeconds: 100, ranges: [], owner: null });
});

test('parseMuteInfo returns null without a video', () => {
  assert.equal(parseMuteInfo({ data: { video: null } }), null);
  assert.equal(parseMuteInfo(null), null);
});

test('parseMuteInfo drops malformed nodes and keeps their neighbours', () => {
  const nodes = [{ offset: 0, duration: 180 }, { offset: 'x', duration: 180 }, { offset: 360, duration: 180 }];
  const info = parseMuteInfo({ data: { video: { lengthSeconds: 1000, muteInfo: { mutedSegmentConnection: { nodes } } } } });
  assert.deepEqual(info.ranges, [{ offset: 0, duration: 180 }, { offset: 360, duration: 180 }]);
});

test('pickAudioOnlyUrl takes the line after the audio_only STREAM-INF', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60"',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,VIDEO="chunked"',
    'https://x.cloudfront.net/abc/chunked/index-dvr.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"',
    'https://x.cloudfront.net/abc/audio_only/index-dvr.m3u8',
  ].join('\n');
  assert.equal(pickAudioOnlyUrl(master), 'https://x.cloudfront.net/abc/audio_only/index-dvr.m3u8');
  assert.equal(pickAudioOnlyUrl('#EXTM3U\n#EXT-X-STREAM-INF:VIDEO="chunked"\nhttps://x/chunked.m3u8'), null);
});

test('pickRenditions lists the directory of every variant once', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,VIDEO="chunked"',
    'https://x.cloudfront.net/abc/chunked/index-dvr.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,VIDEO="720p60"',
    'https://x.cloudfront.net/abc/720p60/index-dvr.m3u8?x=1',
    '#EXT-X-STREAM-INF:BANDWIDTH=160000,VIDEO="audio_only"',
    'https://x.cloudfront.net/abc/audio_only/index-dvr.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=160000,VIDEO="audio_only"',
    'https://x.cloudfront.net/abc/audio_only/index-dvr.m3u8',
  ].join('\n');
  assert.deepEqual(pickRenditions(master), ['chunked', '720p60', 'audio_only']);
  assert.deepEqual(pickRenditions('#EXTM3U'), []);
});

test('parseMediaPlaylist reads base URL, init, starts and muted flags', () => {
  const playlist = parseMediaPlaylist(mediaPlaylist(['0.mp4', '1-muted.mp4', '2.mp4']), PLAYLIST_URL);
  assert.equal(playlist.baseUrl, 'https://x.net/abc/audio_only/');
  assert.equal(playlist.initUri, 'init-0.mp4');
  assert.deepEqual(playlist.segments.map((s) => s.start), [0, 10, 20]);
  assert.deepEqual(playlist.segments.map((s) => s.muted), [false, true, false]);
  assert.deepEqual(playlist.segments.map((s) => s.duration), [10, 10, 10]);
});

test('parseMediaPlaylist without EXT-X-MAP has no init', () => {
  const playlist = parseMediaPlaylist(mediaPlaylist(['0.ts', '1-muted.ts'], { init: null }), PLAYLIST_URL);
  assert.equal(playlist.initUri, null);
});

test('unmutedName swaps -muted for -unmuted and ignores other names', () => {
  assert.equal(unmutedName('972-muted.mp4'), '972-unmuted.mp4');
  assert.equal(unmutedName('972-muted.ts'), '972-unmuted.ts');
  assert.equal(unmutedName('972.mp4'), null);
});

test('buildCdnRanges maps a mute range to unmuted segment URLs', () => {
  const ranges = buildCdnRanges(playlistOf(30, 12, 14), [{ offset: 120, duration: 30 }]);
  assert.equal(ranges.length, 1);
  assert.equal(ranges[0].start, 120);
  assert.equal(ranges[0].end, 150);
  assert.equal(ranges[0].source, 'cdn');
  assert.equal(ranges[0].initUrl, 'https://x.net/abc/audio_only/init-0.mp4');
  assert.equal(ranges[0].playFrom, 110);
  assert.equal(ranges[0].timeBase, null);
  assert.equal(ranges[0].leadIn, true);
  assert.deepEqual(ranges[0].segments.map((s) => s.url), [
    'https://x.net/abc/audio_only/11.mp4',
    'https://x.net/abc/audio_only/12-unmuted.mp4',
    'https://x.net/abc/audio_only/13-unmuted.mp4',
    'https://x.net/abc/audio_only/14-unmuted.mp4',
  ]);
  assert.deepEqual(ranges[0].segments.map((s) => s.start), [110, 120, 130, 140]);
});

test('buildCdnRanges has no lead-in for a range at the very start', () => {
  const [range] = buildCdnRanges(playlistOf(30, 0, 2), [{ offset: 0, duration: 30 }]);
  assert.equal(range.playFrom, 0);
  assert.equal(range.leadIn, false);
  assert.equal(range.segments[0].url, 'https://x.net/abc/audio_only/0-unmuted.mp4');
});

test('buildCdnRanges takes the unmuted file for a muted lead-in', () => {
  const ranges = buildCdnRanges(playlistOf(30, 9, 14), [{ offset: 90, duration: 30 }, { offset: 120, duration: 30 }]);
  assert.equal(ranges[1].playFrom, 110);
  assert.equal(ranges[1].segments[0].url, 'https://x.net/abc/audio_only/11-unmuted.mp4');
});

test('buildCdnRanges returns nothing for TS playlists', () => {
  assert.deepEqual(buildCdnRanges(playlistOf(30, 12, 14, { init: null }), [{ offset: 120, duration: 30 }]), []);
});

test('buildCdnRanges skips a mute range without muted segments', () => {
  assert.deepEqual(buildCdnRanges(playlistOf(30, -1, -1), [{ offset: 120, duration: 30 }]), []);
});

function box(type, ...parts) {
  const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set([...type].map((c) => c.charCodeAt(0)), 4);
  let offset = 8;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function words(...values) {
  const out = new Uint8Array(values.length * 4);
  values.forEach((value, i) => new DataView(out.buffer).setUint32(i * 4, value));
  return out;
}

function mdhd(version, timescale) {
  return version
    ? box('mdhd', words(0x01000000, 0, 0, 0, 0, timescale, 0, 0))
    : box('mdhd', words(0, 0, 0, timescale, 0, 0));
}

function tfdt(version, value) {
  return version ? box('tfdt', words(0x01000000, Math.floor(value / 2 ** 32), value % 2 ** 32)) : box('tfdt', words(0, value));
}

const init = (header) => box('moov', box('mvhd', words(0, 0, 0, 1000, 0)), box('trak', box('tkhd', words(0)), box('mdia', header)));
const segment = (time, mdat = box('mdat', new Uint8Array(16))) => {
  const moof = box('moof', box('mfhd', words(0, 1)), box('traf', box('tfhd', words(0x020000, 1)), time));
  const out = new Uint8Array(moof.length + mdat.length);
  out.set(moof);
  out.set(mdat, moof.length);
  return out;
};

test('parseTimescale reads mdhd of both versions', () => {
  assert.equal(parseTimescale(init(mdhd(0, 48000))), 48000);
  assert.equal(parseTimescale(init(mdhd(1, 44100))), 44100);
  assert.equal(parseTimescale(new Uint8Array([1, 2, 3])), null);
});

test('parseDecodeTime reads the first tfdt of both versions', () => {
  assert.equal(parseDecodeTime(segment(tfdt(1, 53858320))), 53858320);
  assert.equal(parseDecodeTime(segment(tfdt(0, 2976784))), 2976784);
  assert.equal(parseDecodeTime(segment(tfdt(1, 5 * 2 ** 32 + 7))), 5 * 2 ** 32 + 7);
});

test('parseDecodeTime works on a cut-off download', () => {
  const full = segment(tfdt(1, 53858320), box('mdat', new Uint8Array(5000)));
  assert.equal(parseDecodeTime(full.slice(0, 200)), 53858320);
  assert.equal(parseDecodeTime(new Uint8Array(0)), null);
});

function withBlockedSubarray(bytes) {
  Object.defineProperty(bytes, 'subarray', {
    value() {
      throw new Error('Permission denied to access property "constructor"');
    },
  });
  return bytes;
}

test('MP4 box parsers do not call subarray (Firefox Xray wrapper)', () => {
  assert.equal(parseTimescale(withBlockedSubarray(init(mdhd(0, 48000)))), 48000);
  assert.equal(parseDecodeTime(withBlockedSubarray(segment(tfdt(1, 53858320)))), 53858320);
});
