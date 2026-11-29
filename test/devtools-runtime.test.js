const assert = require('node:assert/strict');
const test = require('node:test');

require('./helpers/build-globals').defineBuildGlobals();
require('./helpers/fake-browser').installFakeBrowser();

const { previewPlate } = require('../dist-types/devtools/runtime.js');
const { EMPTY_OVERRIDES } = require('../dist-types/devtools/model.js');

test('the connection preview counts down instead of freezing at 10 s', () => {
  const o = { ...EMPTY_OVERRIDES, preview: { update: null, connection: true } };
  const left = (now) => previewPlate(o, '1.4.0', now).retryAt - now;
  assert.equal(left(1_000_000), 10_000);
  assert.equal(left(1_003_000), 7_000);
  assert.equal(left(1_009_999), 1);
  assert.equal(left(1_010_000), 10_000);
});
