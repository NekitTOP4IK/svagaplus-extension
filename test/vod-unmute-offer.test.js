const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const test = require('node:test');

const { renderServerOffer } = require('../dist-types/features/vod-unmute/offer.js');

const ALERT = '<div data-test-selector="muted-segments-alert-overlay-presentation__wrapper"><div class="muted-segments-alert__content">'
  + '<p class="CoreText-x">Видео содержит материалы, принадлежащие третьей стороне.</p></div></div>';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function page(html = ALERT) {
  return new JSDOM(`<body><div class="player">${html}</div></body>`, { url: 'https://www.twitch.tv/videos/1' }).window.document;
}

const plate = (doc) => doc.querySelector('.muted-segments-alert__content');
const offers = (doc) => [...doc.querySelectorAll('.svp-server-offer')];
const buttons = (doc) => [...doc.querySelectorAll('.svp-server-offer button')];
const noop = { onShown() {}, onEnable() {}, onDismiss() {} };

test('adds a row with the question and two buttons under the Twitch text', () => {
  const doc = page();
  renderServerOffer(doc, noop);
  const [row] = offers(doc);
  assert.equal(row.parentElement, plate(doc));
  assert.ok(plate(doc).classList.contains('svp-server-offer-host'));
  assert.equal(row.querySelector('.svp-server-offer__text').textContent, 'Включить звук с сервера Свага+?');
  assert.deepEqual(buttons(doc).map((b) => b.textContent), ['Включить', 'Не сейчас']);
  assert.equal(plate(doc).querySelector('p.CoreText-x').textContent, 'Видео содержит материалы, принадлежащие третьей стороне.');
});

test('buttons call their handlers', () => {
  const doc = page();
  const clicks = [];
  renderServerOffer(doc, { onShown() {}, onEnable: () => clicks.push('enable'), onDismiss: () => clicks.push('dismiss') });
  const [enable, dismiss] = buttons(doc);
  enable.click();
  dismiss.click();
  assert.deepEqual(clicks, ['enable', 'dismiss']);
});

test('waits for the alert and redraws after Twitch re-renders it', async () => {
  const doc = page('');
  renderServerOffer(doc, noop);
  assert.equal(offers(doc).length, 0);
  doc.querySelector('.player').innerHTML = ALERT;
  await flush();
  assert.equal(offers(doc).length, 1);
  doc.querySelector('.player').innerHTML = ALERT;
  await flush();
  assert.equal(offers(doc).length, 1);
  assert.equal(offers(doc)[0].parentElement, plate(doc));
  assert.ok(plate(doc).classList.contains('svp-server-offer-host'));
});

test('dispose leaves the Twitch plate as it was', async () => {
  const doc = page();
  const before = plate(doc).outerHTML;
  const offer = renderServerOffer(doc, noop);
  offer.dispose();
  assert.equal(plate(doc).outerHTML, before);
  doc.querySelector('.player').innerHTML = ALERT;
  await flush();
  assert.equal(offers(doc).length, 0);
});

test('reports the offer as shown once, when the row first lands on the plate', async () => {
  const doc = page('');
  let shown = 0;
  renderServerOffer(doc, { ...noop, onShown: () => { shown++; } });
  assert.equal(shown, 0);
  doc.querySelector('.player').innerHTML = ALERT;
  await flush();
  assert.equal(shown, 1);
  doc.querySelector('.player').innerHTML = ALERT;
  await flush();
  assert.equal(offers(doc).length, 1);
  assert.equal(shown, 1);
});
