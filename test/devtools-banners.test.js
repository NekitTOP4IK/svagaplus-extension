const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('<body><div id="chat"><div class="chat-input"></div></div><div id="stack"></div><div id="notice"></div></body>', {
  url: 'https://www.twitch.tv/foo',
});
dom.window.setInterval = () => 0;
dom.window.clearInterval = () => undefined;
dom.window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
global.window = dom.window;
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
global.Element = dom.window.Element;
global.Node = dom.window.Node;
global.MutationObserver = dom.window.MutationObserver;
require('./helpers/build-globals').defineBuildGlobals();
const { installFakeBrowser } = require('./helpers/fake-browser');
const { installFakeIo } = require('./helpers/fake-io');

const fake = installFakeBrowser();
const io = installFakeIo();

const { startChatNotices, startPopupBanners } = require('../dist-types/features/banners/index.js');
const { startPopupUpdateNotice } = require('../dist-types/features/update-notice/index.js');
const { applySnapshot } = require('../dist-types/features/banners/stream.js');
const { BANNER_DISMISSED_KEY, UPDATE_STATE_KEY, setBannerDismissed } = require('../dist-types/shared/storage.js');

const KEY = 'svagaplus_devtools';
const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
const plateText = () => document.querySelector('#chat .svp-notice')?.textContent ?? null;
const closePlate = () => document.querySelector('#chat .svp-notice__close').click();

const server = { id: 1, type: 'info', title: null, message: 'server info', dismissible: true, targets: ['chat', 'popup'] };
const local = (id, patch = {}) => ({
  id,
  type: 'danger',
  title: null,
  message: `local ${id}`,
  dismissible: true,
  targets: ['chat', 'popup'],
  maintenance: null,
  ...patch,
});

async function setOverrides(value) {
  await fake.storage.local.set({ [KEY]: value });
  await wait();
}

test('a local banner joins the queue by priority', async () => {
  await applySnapshot({ revision: 'r1', banners: [server] });
  await setBannerDismissed([]);
  io.socket();
  startChatNotices();
  io.socket().fire('connect');
  await wait();
  assert.match(plateText(), /server info/);

  await setOverrides({ localBanners: [local(-1)] });
  assert.match(plateText(), /local -1/);
});

test('closing a local banner hides only it', async () => {
  closePlate();
  await wait();
  assert.deepEqual(fake.store[KEY].localDismissed, [-1]);
  assert.deepEqual(fake.store[BANNER_DISMISSED_KEY], []);
  assert.match(plateText(), /server info/);
});

test('connection preview wins and closes into clearPreview', async () => {
  const updateBefore = JSON.stringify(fake.store[UPDATE_STATE_KEY]);
  await setOverrides({ ...fake.store[KEY], preview: { update: null, connection: true } });
  assert.match(plateText(), /Потеряно соединение с сервером\./);

  closePlate();
  await wait();
  assert.equal(fake.store[KEY].preview.connection, false);
  assert.equal(JSON.stringify(fake.store[UPDATE_STATE_KEY]), updateBefore);
  assert.match(plateText(), /server info/);
});

test('an update preview shows in chat and closes into clearPreview', async () => {
  await setOverrides({ ...fake.store[KEY], preview: { update: 'update', connection: false } });
  assert.match(plateText(), /Доступно обновление/);
  closePlate();
  await wait();
  assert.equal(fake.store[KEY].preview.update, null);
  assert.equal(fake.store[UPDATE_STATE_KEY], undefined);
});

test('the popup shows local popup banners and update previews', async () => {
  const stack = document.getElementById('stack');
  const notice = document.getElementById('notice');
  await setOverrides({ localBanners: [local(-2, { targets: ['popup'], message: 'popup only' })] });
  startPopupBanners(stack);
  startPopupUpdateNotice(notice);
  await wait();
  assert.match(stack.textContent, /popup only/);
  assert.match(stack.textContent, /server info/);

  await setOverrides({ ...fake.store[KEY], preview: { update: 'warning', connection: false } });
  assert.match(notice.textContent, /Версия больше не поддерживается/);
  notice.querySelector('.svp-notice__close').click();
  await wait();
  assert.equal(fake.store[KEY].preview.update, null);
  assert.equal(notice.textContent, '');
});

test.after(() => dom.window.close());
