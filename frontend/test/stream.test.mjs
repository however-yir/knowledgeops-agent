// Run from frontend/ with node --test. Vite resolves import.meta.env as in the app.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let server;
let streamReactChat;
before(async () => {
  server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  ({ streamReactChat } = await server.ssrLoadModule('/src/api/client.ts'));
});
after(() => server.close());

async function replay(t, raw, chunkSize) {
  const bytes = new TextEncoder().encode(raw);
  const stream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) {
        controller.enqueue(bytes.subarray(i, i + chunkSize));
      }
      controller.close();
    },
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(stream));
  const events = [];
  await streamReactChat({ prompt: 'hello', chatId: 'c1' }, undefined, (name, payload) => {
    events.push([name, payload]);
  });
  return events;
}

for (const chunkSize of [1, 7, 4096]) {
  test('mixed SSE frames with byte chunk size ' + chunkSize, async (t) => {
    const raw =
      ': keepalive\r\n\r\n' +
      'event: trace\r\ndata: {"step":1}\r\n\r\n' +
      'data:event: token\ndata:data: {"token":"中文🌏"}\n\n' +
      'data: first\ndata: second\n\n' +
      'data: {"token":"left"}\n\r\n' +
      'data: {"token":"right"}\r\n\n' +
      'event: done\ndata: {"answer":"ok"}';
    assert.deepEqual(await replay(t, raw, chunkSize), [
      ['trace', { step: 1 }],
      ['token', { token: '中文🌏' }],
      ['token', 'first\nsecond'],
      ['token', { token: 'left' }],
      ['token', { token: 'right' }],
      ['done', { answer: 'ok' }],
    ]);
  });
}

test('emits each buffered token once and retains a final error event', async (t) => {
  const raw = 'data: {"token":"a"}\n\n'.repeat(1024) + 'event: error\ndata: invalid\n\n';
  const events = await replay(t, raw, raw.length);
  assert.equal(events.length, 1025);
  assert.deepEqual(events.slice(0, -1), Array(1024).fill(['token', { token: 'a' }]));
  assert.deepEqual(events.at(-1), ['error', 'invalid']);
});
