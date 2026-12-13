const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const test = require('node:test');

const dom = new JSDOM('<body></body>', { url: 'https://www.twitch.tv/videos/111' });
global.window = dom.window;
global.document = dom.window.document;
global.history = dom.window.history;
global.location = dom.window.location;

const { dismissServerOffer, restartVodSession, startVodUnmuteContent, stopVodUnmuteContent } = require('../dist-types/features/vod-unmute/index.js');

function recorder() {
  const sessions = [];
  return {
    sessions,
    startSession(vodId, options) {
      const session = {
        vodId,
        options,
        disposed: false,
        disposeOptions: null,
        offerDismissed: 0,
        redirectedNumbers: [],
        dispose(opts) { session.disposed = true; session.disposeOptions = opts ?? null; },
        redirected: () => session.redirectedNumbers,
        dismissOffer() { session.offerDismissed++; },
      };
      sessions.push(session);
      return session;
    },
  };
}

function go(path) {
  history.pushState({}, '', path);
}

function showHero(href) {
  document.body.innerHTML = `<div class="home-offline-hero"><h2>Посмотрите <a href="${href}">трансляцию</a></h2></div>`;
}

test.afterEach(() => {
  stopVodUnmuteContent();
  document.body.innerHTML = '';
  history.replaceState({}, '', '/videos/111');
});

test('starts a session on a VOD page', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['111']);
});

test('switching VOD disposes the old session', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  go('/videos/222');
  assert.equal(r.sessions[0].disposed, true);
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['111', '222']);
  assert.equal(r.sessions[1].disposed, false);
});

test('leaving to a channel page disposes the session', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  go('/olesha');
  assert.equal(r.sessions[0].disposed, true);
  assert.equal(r.sessions.length, 1);
});

test('a URL change that keeps the VOD id keeps the session', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  go('/videos/111?t=1h2m3s');
  assert.equal(r.sessions.length, 1);
  assert.equal(r.sessions[0].disposed, false);
});

test('stopVodUnmuteContent disposes and stops watching', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  stopVodUnmuteContent();
  assert.equal(r.sessions[0].disposed, true);
  go('/videos/333');
  assert.equal(r.sessions.length, 1);
});

test('start twice does not duplicate sessions', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  startVodUnmuteContent(r);
  assert.equal(r.sessions.length, 1);
});

test('popstate is picked up', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  history.replaceState({}, '', '/videos/444');
  window.dispatchEvent(new window.PopStateEvent('popstate'));
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['111', '444']);
});

test('the URL poll catches navigation the history patch cannot see', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const r = recorder();
  startVodUnmuteContent(r);
  dom.window.History.prototype.pushState.call(history, {}, '', '/videos/555');
  assert.equal(r.sessions.length, 1);
  t.mock.timers.tick(1000);
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['111', '555']);
  assert.equal(r.sessions[0].disposed, true);
});

test('restartVodSession on the same VOD disposes the old session and starts a new one', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  restartVodSession();
  assert.equal(r.sessions.length, 2);
  assert.equal(r.sessions[0].disposed, true);
  assert.equal(r.sessions[1].disposed, false);
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['111', '111']);
});

test('restartVodSession off a VOD page starts nothing', () => {
  const r = recorder();
  go('/olesha');
  startVodUnmuteContent(r);
  restartVodSession();
  assert.equal(r.sessions.length, 0);
});

test('a same-VOD restart keeps the redirect and hands its numbers to the new session', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  r.sessions[0].redirectedNumbers = ['12', '13'];
  restartVodSession();
  assert.deepEqual(r.sessions[0].disposeOptions, { keepRedirect: true });
  assert.deepEqual(r.sessions[1].options, { redirected: ['12', '13'] });
});

test('navigation to another VOD clears the redirect and carries nothing', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  r.sessions[0].redirectedNumbers = ['12', '13'];
  go('/videos/222');
  assert.deepEqual(r.sessions[0].disposeOptions, { keepRedirect: false });
  assert.deepEqual(r.sessions[1].options, { redirected: [] });
});

test('a restart after the URL moved to another VOD carries nothing', () => {
  const r = recorder();
  startVodUnmuteContent(r);
  r.sessions[0].redirectedNumbers = ['12'];
  dom.window.History.prototype.pushState.call(history, {}, '', '/videos/666');
  restartVodSession();
  assert.deepEqual(r.sessions[0].disposeOptions, { keepRedirect: false });
  assert.deepEqual(r.sessions[1].options, { redirected: [] });
  assert.equal(r.sessions[1].vodId, '666');
});

test('dismissServerOffer reaches the running session only', () => {
  const r = recorder();
  dismissServerOffer();
  startVodUnmuteContent(r);
  dismissServerOffer();
  assert.equal(r.sessions[0].offerDismissed, 1);
  assert.equal(r.sessions.length, 1);
});

test('the channel home page plays the VOD its hero links to', () => {
  const r = recorder();
  go('/olesha');
  showHero('/videos/777');
  startVodUnmuteContent(r);
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['777']);
});

test('the URL wins over a hero left on the page', () => {
  const r = recorder();
  showHero('/videos/777');
  startVodUnmuteContent(r);
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['111']);
});

test('the URL poll follows the hero to another VOD and away from VODs', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const r = recorder();
  go('/olesha');
  showHero('/videos/777');
  startVodUnmuteContent(r);
  showHero('/videos/888');
  t.mock.timers.tick(1000);
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['777', '888']);
  showHero('/clip/SomeClip');
  t.mock.timers.tick(1000);
  assert.equal(r.sessions.length, 2);
  assert.equal(r.sessions[1].disposed, true);
});

test('restartVodSession on the channel home page restarts the hero VOD', () => {
  const r = recorder();
  go('/olesha');
  showHero('/videos/777');
  startVodUnmuteContent(r);
  restartVodSession();
  assert.deepEqual(r.sessions.map((s) => s.vodId), ['777', '777']);
  assert.equal(r.sessions[0].disposed, true);
});

test('a VOD link outside the hero is not the playing VOD', () => {
  const r = recorder();
  go('/olesha');
  document.body.innerHTML = '<a href="/videos/999">past broadcast</a>';
  startVodUnmuteContent(r);
  assert.equal(r.sessions.length, 0);
});
