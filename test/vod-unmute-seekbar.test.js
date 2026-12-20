const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const test = require('node:test');

const { renderSeekbarRanges } = require('../dist-types/features/vod-unmute/seekbar.js');

const SEEKBAR = '<div data-a-target="player-seekbar"><div class="seekbar-bar">'
  + '<span class="seekbar-segment" style="inset-inline-start: 10%; width: 5%; background-color: rgba(212, 73, 73, 0.5);"></span>'
  + '<span class="thumb"></span></div></div>';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function page(html = SEEKBAR) {
  return new JSDOM(`<body><div class="player">${html}</div></body>`, { url: 'https://www.twitch.tv/videos/1' }).window.document;
}

const ours = (doc) => [...doc.querySelectorAll('.svp-vod-range')];
const cdn = (start, end) => ({ start, end, source: 'cdn' });

test('draws one span per range with percentage geometry', () => {
  const doc = page();
  renderSeekbarRanges(doc, 1000, [cdn(100, 150)]);
  const spans = doc.querySelectorAll('.svp-vod-range.svp-vod-range--cdn');
  assert.equal(spans.length, 1);
  assert.equal(spans[0].style.left, '10%');
  assert.equal(spans[0].style.width, '5%');
});

test('places ranges before the thumb', () => {
  const doc = page();
  renderSeekbarRanges(doc, 1000, [cdn(100, 150)]);
  const children = [...doc.querySelector('.seekbar-bar').children];
  assert.equal(children[children.length - 1].className, 'thumb');
  assert.ok(children[children.length - 2].classList.contains('svp-vod-range'));
});

test('keeps Twitch segments untouched', () => {
  const doc = page();
  const twitch = doc.querySelector('.seekbar-segment');
  const before = twitch.getAttribute('style');
  renderSeekbarRanges(doc, 1000, [cdn(100, 150)]);
  assert.equal(doc.querySelector('.seekbar-segment'), twitch);
  assert.equal(twitch.getAttribute('style'), before);
});

test('redraws after Twitch rebuilds the seekbar', async () => {
  const doc = page();
  renderSeekbarRanges(doc, 1000, [cdn(100, 150)]);
  const old = doc.querySelector('.seekbar-bar');
  const rebuilt = doc.createElement('div');
  rebuilt.className = 'seekbar-bar';
  rebuilt.innerHTML = '<span class="seekbar-segment"></span><span class="thumb"></span>';
  old.replaceWith(rebuilt);
  await flush();
  assert.equal(rebuilt.querySelectorAll('.svp-vod-range').length, 1);
});

test('redraws after Twitch removes our span', async () => {
  const doc = page();
  renderSeekbarRanges(doc, 1000, [cdn(100, 150)]);
  ours(doc)[0].remove();
  await flush();
  assert.equal(ours(doc).length, 1);
});

test('waits for the seekbar to appear', async () => {
  const doc = page('');
  renderSeekbarRanges(doc, 1000, [cdn(100, 150)]);
  assert.equal(ours(doc).length, 0);
  doc.querySelector('.player').innerHTML = SEEKBAR;
  await flush();
  assert.equal(ours(doc).length, 1);
});

test('update replaces ranges and dispose removes them', async () => {
  const doc = page();
  const overlay = renderSeekbarRanges(doc, 1000, [cdn(100, 150), cdn(300, 330)]);
  assert.equal(ours(doc).length, 2);
  overlay.update([cdn(300, 330)]);
  assert.equal(ours(doc).length, 1);
  overlay.update([]);
  assert.equal(ours(doc).length, 0);
  overlay.update([cdn(100, 150)]);
  overlay.dispose();
  assert.equal(ours(doc).length, 0);
  const bar = doc.querySelector('.seekbar-bar');
  bar.replaceWith(bar.cloneNode(true));
  await flush();
  assert.equal(ours(doc).length, 0);
});
