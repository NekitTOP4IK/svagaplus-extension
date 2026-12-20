'use strict';

const fs = require('fs');
const path = require('path');

const MARKER = 'svp-devtools';

function filesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else out.push(full);
  }
  return out;
}

/** Бросает, если в prod-сборке осталось хоть что-то от инструментов разработчика. */
function assertProdClean(dir) {
  if (fs.existsSync(path.join(dir, 'src', 'devtools'))) {
    throw new Error(`${dir}: prod build ships src/devtools`);
  }
  for (const file of filesUnder(dir)) {
    if (fs.readFileSync(file).includes(MARKER)) {
      throw new Error(`${dir}: ${path.relative(dir, file)} contains the devtools marker`);
    }
  }
}

/** Обратная сторона: без маркера в staging проверка prod ничего бы не доказывала. */
function assertStagingHasTools(dir) {
  const popup = path.join(dir, 'src', 'popup', 'popup.js');
  if (!fs.existsSync(popup) || !fs.readFileSync(popup).includes(MARKER)) {
    throw new Error(`${dir}: popup.js lacks the devtools marker`);
  }
}

module.exports = { MARKER, assertProdClean, assertStagingHasTools };

if (require.main === module) {
  const dirs = process.argv.slice(2);
  for (const dir of dirs) assertProdClean(dir);
  console.log(`devtools absent from ${dirs.join(', ')}`);
}
