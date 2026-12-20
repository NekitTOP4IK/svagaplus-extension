const assert = require('node:assert/strict');
const test = require('node:test');

const { createSegmentCache, cacheKey } = require('../dist-types/features/vod-unmute/segment-cache.js');

function fakeFetch(sizes = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const size = sizes[cacheKey(url)] ?? 10;
    return { status: 200, arrayBuffer: async () => new ArrayBuffer(size) };
  };
  return { fetch, calls };
}

const signal = () => new AbortController().signal;

test('the signature query is not part of the key', () => {
  assert.equal(cacheKey('https://s/a/504.mp4?e=1&k=x'), 'https://s/a/504.mp4');
  assert.equal(cacheKey('https://cdn/a/504.mp4'), 'https://cdn/a/504.mp4');
});

test('a segment is downloaded once, even after the key changes', async () => {
  const { fetch, calls } = fakeFetch();
  const cache = createSegmentCache({ fetch });
  await cache.get('https://s/a/504.mp4?e=1&k=x', signal());
  await cache.get('https://s/a/504.mp4?e=1&k=x', signal());
  await cache.get('https://s/a/504.mp4?e=2&k=y', signal());
  assert.equal(calls.length, 1);
});

test('concurrent requests for one segment share a download', async () => {
  const { fetch, calls } = fakeFetch();
  const cache = createSegmentCache({ fetch });
  await Promise.all([cache.get('https://s/a/1.mp4', signal()), cache.get('https://s/a/1.mp4', signal())]);
  assert.equal(calls.length, 1);
});

test('an aborted caller rejects but the download still lands in the cache', async () => {
  let release;
  const calls = [];
  const fetch = (url) => {
    calls.push(url);
    return new Promise((resolve) => {
      release = () => resolve({ status: 200, arrayBuffer: async () => new ArrayBuffer(10) });
    });
  };
  const cache = createSegmentCache({ fetch });
  const controller = new AbortController();
  const first = cache.get('https://s/a/1.mp4', controller.signal);
  controller.abort();
  await assert.rejects(first);
  release();
  await cache.get('https://s/a/1.mp4', signal());
  assert.equal(calls.length, 1);
});

test('a failed download is retried once and not cached', async () => {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    return { status: 503, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const cache = createSegmentCache({ fetch });
  await assert.rejects(cache.get('https://s/a/1.mp4', signal()));
  assert.equal(calls.length, 2);
  await assert.rejects(cache.get('https://s/a/1.mp4', signal()));
  assert.equal(calls.length, 4);
});

test('the least recently used segments leave when the cache is full', async () => {
  const { fetch, calls } = fakeFetch();
  const cache = createSegmentCache({ fetch, maxBytes: 25 });
  await cache.get('https://s/a/1.mp4', signal());
  await cache.get('https://s/a/2.mp4', signal());
  await cache.get('https://s/a/1.mp4', signal());
  await cache.get('https://s/a/3.mp4', signal());
  await cache.get('https://s/a/1.mp4', signal());
  assert.equal(calls.length, 3);
  await cache.get('https://s/a/2.mp4', signal());
  assert.equal(calls.length, 4);
});
