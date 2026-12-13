const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const test = require('node:test');

const { mutedNoticeText, renderMutedNotice } = require('../dist-types/features/vod-unmute/notice.js');

const ALERT = '<div data-test-selector="muted-segments-alert-overlay-presentation__wrapper"><div class="muted-segments-alert__content">'
  + '<p class="CoreText-x">Видео содержит материалы, принадлежащие третьей стороне.</p></div></div>';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function page(html = ALERT) {
  return new JSDOM(`<body><div class="player">${html}</div></body>`, { url: 'https://www.twitch.tv/videos/1' }).window.document;
}

const twitch = (doc) => doc.querySelector('.muted-segments-alert__content p:not(.svp-muted-notice)');
const ours = (doc) => [...doc.querySelectorAll('.svp-muted-notice')];
const plate = (doc) => doc.querySelector('.muted-segments-alert__content');

test('hides the Twitch text and shows ours in its typography', () => {
  const doc = page();
  renderMutedNotice(doc, 'вернёт звук.');
  assert.ok(twitch(doc).classList.contains('svp-muted-notice-hidden'));
  const [notice] = ours(doc);
  assert.equal(notice.textContent, 'СВАГА+ вернёт звук.');
  assert.ok(notice.classList.contains('CoreText-x'));
  assert.equal(notice.querySelector('.svp-muted-notice__brand').textContent, 'СВАГА+');
});

test('marks the alert plate itself so the stripe sits on its edge', () => {
  const doc = page();
  const notice = renderMutedNotice(doc, 'вернёт звук.');
  assert.ok(plate(doc).classList.contains('svp-muted-notice-host'));
  notice.dispose();
  assert.equal(plate(doc).classList.contains('svp-muted-notice-host'), false);
});

test('waits for the alert to appear', async () => {
  const doc = page('');
  renderMutedNotice(doc, 'вернёт звук.');
  assert.equal(ours(doc).length, 0);
  doc.querySelector('.player').innerHTML = ALERT;
  await flush();
  assert.equal(ours(doc).length, 1);
});

test('redraws after Twitch re-renders the alert', async () => {
  const doc = page();
  renderMutedNotice(doc, 'вернёт звук.');
  doc.querySelector('.player').innerHTML = ALERT;
  await flush();
  assert.equal(ours(doc).length, 1);
  assert.ok(twitch(doc).classList.contains('svp-muted-notice-hidden'));
});

test('update changes the text and dispose brings the Twitch text back', async () => {
  const doc = page();
  const notice = renderMutedNotice(doc, 'вернёт звук.');
  notice.update('вернёт звук в 1 из 3.');
  assert.equal(ours(doc)[0].textContent, 'СВАГА+ вернёт звук в 1 из 3.');
  notice.dispose();
  assert.equal(ours(doc).length, 0);
  assert.equal(twitch(doc).classList.contains('svp-muted-notice-hidden'), false);
  doc.querySelector('.player').innerHTML = ALERT;
  await flush();
  assert.equal(ours(doc).length, 0);
});

test('the notice text names the Svaga+ server when some audio comes from it', () => {
  assert.match(mutedNoticeText(2, 3, true), /или голубым, если звук получен с сервера СВАГА\+\)/);
  assert.match(mutedNoticeText(2, 3, true), /^попробует вернуть звук в 2 из 3 заглушённых фрагментов/);
  assert.doesNotMatch(mutedNoticeText(2, 3, false), /Свага\+/);
});
