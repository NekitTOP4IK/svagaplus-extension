const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { defineBuildGlobals } = require('./helpers/build-globals');

defineBuildGlobals();
require('./helpers/fake-browser').installFakeBrowser();

const ROOT = path.join(__dirname, '..');

test('seam and seam.prod export the same names', () => {
  const seam = require('../dist-types/devtools/seam.js');
  const prod = require('../dist-types/devtools/seam.prod.js');
  const names = (mod) => Object.keys(mod).filter((name) => name !== 'DEVTOOLS_MARKER').sort();
  assert.deepEqual(names(prod), names(seam));
  assert.equal(seam.DEVTOOLS_MARKER, 'svp-devtools');
});

test('seam.prod has no marker', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/devtools/seam.prod.ts'), 'utf8');
  assert.equal(source.includes('svp-devtools'), false);
});

test('prod verification catches a leaked marker or devtools folder', () => {
  const os = require('node:os');
  const { assertProdClean } = require('../scripts/verify-devtools.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svp-verify-'));
  try {
    fs.mkdirSync(path.join(dir, 'src', 'app'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'app', 'content.js'), 'console.log(1)');
    assert.doesNotThrow(() => assertProdClean(dir));
    fs.writeFileSync(path.join(dir, 'src', 'app', 'content.js'), 'x("svp-devtools")');
    assert.throws(() => assertProdClean(dir), /contains the devtools marker/);
    fs.writeFileSync(path.join(dir, 'src', 'app', 'content.js'), 'console.log(1)');
    fs.mkdirSync(path.join(dir, 'src', 'devtools'));
    assert.throws(() => assertProdClean(dir), /ships src\/devtools/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('staging verification requires the tools in the popup bundle', () => {
  const os = require('node:os');
  const { assertStagingHasTools } = require('../scripts/verify-devtools.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svp-verify-'));
  try {
    fs.mkdirSync(path.join(dir, 'src', 'popup'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'popup', 'popup.js'), 'console.log(1)');
    assert.throws(() => assertStagingHasTools(dir), /popup\.js lacks the devtools/);
    fs.writeFileSync(path.join(dir, 'src', 'popup', 'popup.js'), 'el.setAttribute("data-svp-devtools", "")');
    assert.doesNotThrow(() => assertStagingHasTools(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
