const assert = require('node:assert/strict');
const test = require('node:test');

require('./helpers/build-globals').defineBuildGlobals();
const chrome = require('./helpers/extension-env').stubExtensionApis();

const store = {};
chrome.storage.local.get = async (keys) => {
  const wanted = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(store);
  return Object.fromEntries(wanted.filter((key) => key in store).map((key) => [key, store[key]]));
};
chrome.storage.local.set = async (values) => { Object.assign(store, values); };

require('../dist-types/app/background.js');

const listener = chrome.__runtimeMessageListeners[0];
const update = (settings) => listener({ type: 'settings:update', settings }, { id: chrome.runtime.id });

test('turning server audio on in the popup marks the offer as shown', async () => {
  store.svagaplus_settings = {};
  const result = await update({ vodServerAudioEnabled: true });
  assert.equal(result.ok, true);
  assert.equal(result.settings.vodServerAudioEnabled, true);
  assert.equal(result.settings.vodServerAudioOffered, true);
});

test('turning server audio off in the popup also marks the offer as shown', async () => {
  store.svagaplus_settings = {};
  const result = await update({ vodServerAudioEnabled: false });
  assert.equal(result.settings.vodServerAudioOffered, true);
});

test('other settings leave the offer mark alone', async () => {
  store.svagaplus_settings = {};
  const result = await update({ socialRatingEnabled: false });
  assert.equal(result.settings.vodServerAudioOffered, false);
});
