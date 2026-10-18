const assert = require('node:assert/strict');
const test = require('node:test');

require('./helpers/build-globals').defineBuildGlobals();
const { installFakeBrowser } = require('./helpers/fake-browser');

const fake = installFakeBrowser();

const info = {
  zip_version: '1.4.0',
  store_version: '1.3.5',
  download_url: '/cdn/svaga-1.4.0.zip',
  store_url_new: 'https://chromewebstore.google.com/detail/svaga',
  min_version: '1.2.0',
};
const requests = [];
global.fetch = async (url) => {
  requests.push(String(url));
  return { ok: true, json: async () => info };
};

const { handleDevtoolsMessage } = require('../dist-types/devtools/seam.js');
const { checkForUpdate } = require('../dist-types/features/update-notice/background.js');
const { UPDATE_STATE_KEY } = require('../dist-types/shared/storage.js');

test('devtools:checkUpdate runs the real check with the overridden target', async () => {
  await checkForUpdate();
  assert.equal(fake.store[UPDATE_STATE_KEY].release.version, '1.4.0');

  await fake.storage.local.set({ svagaplus_devtools: { installTarget: 'store' } });
  const answer = await handleDevtoolsMessage({ type: 'devtools:checkUpdate' }, { checkForUpdate });
  assert.equal(answer.ok, true);
  assert.equal(answer.state.release.version, '1.3.5');
  assert.equal(fake.store[UPDATE_STATE_KEY].release.version, '1.3.5');
  assert.equal(requests.length, 2);
  assert.match(requests[1], /\/api\/extension\/info$/);
});

test('unknown devtools messages are left alone', () => {
  assert.equal(handleDevtoolsMessage({ type: 'devtools:nope' }, { checkForUpdate }), undefined);
});
