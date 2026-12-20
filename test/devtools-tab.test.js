const assert = require('node:assert/strict');
const test = require('node:test');

require('./helpers/build-globals').defineBuildGlobals();
const { installFakeBrowser } = require('./helpers/fake-browser');

const fake = installFakeBrowser();
let tabs = [];
let sendError = null;
fake.tabs = {
  query: async () => tabs,
  sendMessage: async (tabId, message) => {
    if (sendError) throw sendError;
    return { tabId, echo: message };
  },
};

const { activeTwitchTab, askTab } = require('../dist-types/devtools/popup/tab.js');

test('no twitch tab means null', async () => {
  tabs = [{ id: 4, url: 'https://example.com/' }];
  assert.equal(await activeTwitchTab(), null);
  tabs = [];
  assert.equal(await activeTwitchTab(), null);
});

test('a twitch tab gives its id', async () => {
  tabs = [{ id: 7, url: 'https://www.twitch.tv/somechannel' }];
  assert.equal(await activeTwitchTab(), 7);
});

test('askTab answers null when the tab cannot be reached', async () => {
  assert.deepEqual(await askTab(7, { type: 'devtools:room' }), { tabId: 7, echo: { type: 'devtools:room' } });
  sendError = new Error('Could not establish connection');
  assert.equal(await askTab(7, { type: 'devtools:room' }), null);
});
