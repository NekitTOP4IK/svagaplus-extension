const assert = require('node:assert/strict');
const test = require('node:test');

const {
  buildRedirectRules,
  isRedirectRequest,
  parseCdnLocation,
  rangeMayBeBuffered,
  restoredNumber,
  segmentCheckUrls,
} = require('../dist-types/features/vod-unmute/redirect.js');

const VOD_PATH = 'f8e35a58f4bfb0eceefa_olesha_317353333718_1795694664';
const BASE = `https://dgeft87wbj63p.cloudfront.net/${VOD_PATH}/audio_only/`;

test('parseCdnLocation reads host and VOD path from the audio playlist base', () => {
  assert.deepEqual(parseCdnLocation(BASE), { host: 'dgeft87wbj63p.cloudfront.net', vodPath: VOD_PATH });
  assert.equal(parseCdnLocation('https://host/a/b/audio_only/'), null);
  assert.equal(parseCdnLocation('http://host/path/audio_only/'), null);
  assert.equal(parseCdnLocation('https://host/pa(th/audio_only/'), null);
  assert.equal(parseCdnLocation('not a url'), null);
});

test('restoredNumber takes the segment number from an unmuted URL', () => {
  assert.equal(restoredNumber(`${BASE}108-unmuted.mp4`), '108');
  assert.equal(restoredNumber(`${BASE}107.mp4`), null);
  assert.equal(restoredNumber(`${BASE}108-muted.mp4`), null);
});

test('rules group segments, scoped to the tab and the VOD hash, keeping the rendition', () => {
  const numbers = Array.from({ length: 12 }, (_, i) => String(100 + i));
  const rules = buildRedirectRules({ host: 'h', vodPath: VOD_PATH, numbers }, 7, 40, 8);
  assert.equal(rules.length, 2);
  assert.deepEqual(rules.map((rule) => rule.id), [40, 41]);
  assert.deepEqual(rules[0].condition.tabIds, [7]);
  assert.deepEqual(rules[0].condition.resourceTypes, ['xmlhttprequest', 'media', 'other']);
  assert.equal(rules[0].action.type, 'redirect');
  assert.equal(rules[0].action.redirect.regexSubstitution, '\\1\\2-unmuted.mp4');
  assert.equal(rules[1].condition.regexFilter, '^(https://[^/]+/f8e35a58f4bfb0eceefa[^/]*/[^/]+/)(108|109|110|111)-muted\\.mp4');

  const re = new RegExp(rules[0].condition.regexFilter);
  const url = `https://any.cloudfront.net/${VOD_PATH}/720p60/104-muted.mp4`;
  assert.equal(url.replace(re, '$1$2-unmuted.mp4'), `https://any.cloudfront.net/${VOD_PATH}/720p60/104-unmuted.mp4`);
  assert.equal(re.test(`https://any.cloudfront.net/${VOD_PATH}/720p60/1104-muted.mp4`), false);
  assert.equal(re.test(`https://any.cloudfront.net/${VOD_PATH}/720p60/108-muted.mp4`), false);
  assert.equal(re.test(`https://any.cloudfront.net/other_vod/720p60/104-muted.mp4`), false);
});

test('isRedirectRequest accepts only safe hosts, paths and numbers', () => {
  const ok = { host: 'dgeft87wbj63p.cloudfront.net', vodPath: VOD_PATH, numbers: ['108', '109'] };
  assert.equal(isRedirectRequest(ok), true);
  assert.equal(isRedirectRequest({ ...ok, numbers: [] }), false);
  assert.equal(isRedirectRequest({ ...ok, numbers: ['10|.*'] }), false);
  assert.equal(isRedirectRequest({ ...ok, vodPath: 'a(b' }), false);
  assert.equal(isRedirectRequest({ ...ok, host: 'a/b' }), false);
  assert.equal(isRedirectRequest({ ...ok, numbers: Array.from({ length: 5001 }, () => '1') }), false);
  assert.equal(isRedirectRequest(null), false);
});

test('segmentCheckUrls checks every restored segment in audio_only and the edges in each video rendition', () => {
  const range = {
    leadIn: true,
    segments: [107, 108, 109, 110].map((n) => ({ url: `${BASE}${n === 107 ? '107' : `${n}-unmuted`}.mp4` })),
  };
  const location = { host: 'dgeft87wbj63p.cloudfront.net', vodPath: VOD_PATH };
  const urls = segmentCheckUrls(range, location, ['chunked', '720p60', 'audio_only']);
  const at = (rendition, n) => `https://dgeft87wbj63p.cloudfront.net/${VOD_PATH}/${rendition}/${n}-unmuted.mp4`;
  assert.deepEqual(urls.sort(), [
    at('720p60', 108), at('720p60', 110),
    at('audio_only', 108), at('audio_only', 109), at('audio_only', 110),
    at('chunked', 108), at('chunked', 110),
  ].sort());
});

test('rangeMayBeBuffered covers buffered spans, the play position and one segment of lookahead', () => {
  const range = { start: 1080, end: 1100 };
  assert.equal(rangeMayBeBuffered(range, [], 0), false);
  assert.equal(rangeMayBeBuffered(range, [[1050, 1070]], 1050), true);
  assert.equal(rangeMayBeBuffered(range, [[1000, 1060]], 1000), false);
  assert.equal(rangeMayBeBuffered(range, [], 1075), true);
  assert.equal(rangeMayBeBuffered(range, [[1110, 1130]], 1110), false);
  assert.equal(rangeMayBeBuffered(range, [[1090, 1095]], 1090), true);
});

test('rangeMayBeBuffered covers what the player fetches right after it starts at a position', () => {
  const range = { start: 1080, end: 1100 };
  assert.equal(rangeMayBeBuffered(range, [[1035, 1041]], 1035), true);
  assert.equal(rangeMayBeBuffered(range, [], 1035), true);
  assert.equal(rangeMayBeBuffered(range, [], 1025), false);
});
