const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const dom = new JSDOM(`<body><main class="popup">
  <header class="header"><img class="brand-mark" alt=""><div class="brand-copy"><h1>Свага+</h1><p>Свагометр и соц. рейтинг</p></div></header>
  <div id="updateNotice"></div>
  <section id="account" class="panel">Аккаунт</section>
</main></body>`, { url: 'https://extension.test/src/popup/popup.html' });
global.window = dom.window;
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
global.Element = dom.window.Element;
global.Node = dom.window.Node;
global.sessionStorage = dom.window.sessionStorage;
require('./helpers/build-globals').defineBuildGlobals();
const { installFakeBrowser } = require('./helpers/fake-browser');

const fake = installFakeBrowser();
fake.storage.local.remove = async (key) => {
  delete fake.store[key];
};

const { mountDevtoolsShell } = require('../dist-types/devtools/popup/shell.js');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const wrench = () => document.querySelector('.svp-dt-wrench');
const subtitle = () => document.querySelector('.brand-copy p').textContent;
const pageState = (selector) => document.querySelector(selector).dataset.state;

test('the wrench swaps the main page for the tools page and back', async () => {
  mountDevtoolsShell();
  await flush();

  assert.ok(document.querySelector('main.popup').hasAttribute('data-svp-devtools'));
  assert.ok(document.querySelector('.svp-dt-page--main #account'), 'popup content moves into the main page');
  assert.equal(wrench().getAttribute('aria-pressed'), 'false');
  assert.equal(pageState('.svp-dt-page--main'), 'on');
  assert.equal(pageState('.svp-dt-page--tools'), 'off');

  wrench().click();
  assert.equal(wrench().getAttribute('aria-pressed'), 'true');
  assert.equal(pageState('.svp-dt-page--main'), 'off');
  assert.equal(pageState('.svp-dt-page--tools'), 'on');
  assert.ok(document.querySelector('.svp-dt-page--main').inert);
  assert.equal(subtitle(), 'Инструменты разработчика');

  wrench().click();
  assert.equal(pageState('.svp-dt-page--main'), 'on');
  assert.equal(subtitle(), 'Свагометр и соц. рейтинг');
});

test('active overrides show on the strip and the wrench, and reset clears them', async () => {
  const strip = () => document.querySelector('.svp-dt-active');
  assert.equal(strip().hidden, true);
  assert.equal(wrench().classList.contains('has-overrides'), false);

  await fake.storage.local.set({ svagaplus_devtools: { version: '9.9.9' } });
  await flush();
  assert.equal(strip().hidden, false);
  assert.match(strip().textContent, /версия 9\.9\.9/);
  assert.equal(wrench().classList.contains('has-overrides'), true);

  strip().querySelector('button').click();
  await flush();
  assert.equal('svagaplus_devtools' in fake.store, false);
});
