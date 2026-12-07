import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { BridgeClient } from '../../src/runtime/client.js';

interface FakeBridge {
  port: number;
  received: string[];
  close: () => Promise<void>;
}

/** Minimal bridge stand-in: one request per connection, answers with a line. */
async function fakeBridge(handler: (request: any) => string | null): Promise<FakeBridge> {
  const received: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      const line = buffer.slice(0, newline);
      received.push(line);
      const request = JSON.parse(line);
      const answer = handler(request);
      if (answer === null) {
        socket.destroy();
        return;
      }
      socket.write(answer + '\n');
      socket.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('request sends one JSON line and parses the answer', async () => {
  const bridge = await fakeBridge((request) => JSON.stringify({ ok: true, cmd: request.cmd, value: 7 }));
  try {
    const client = new BridgeClient(bridge.port);
    const response = await client.request({ cmd: 'ping' });
    assert.equal(response.ok, true);
    assert.equal(response.value, 7);
    assert.equal(JSON.parse(bridge.received[0]).cmd, 'ping');
  } finally {
    await bridge.close();
  }
});

test('a rejection from the bridge comes back as ok:false, not a throw', async () => {
  const bridge = await fakeBridge(() => JSON.stringify({ ok: false, error: 'no node' }));
  try {
    const response = await new BridgeClient(bridge.port).request({ cmd: 'node_get', path: 'X' });
    assert.equal(response.ok, false);
    assert.equal(response.error, 'no node');
  } finally {
    await bridge.close();
  }
});

test('invalid JSON from the bridge rejects with a readable error', async () => {
  const bridge = await fakeBridge(() => 'not json');
  try {
    await assert.rejects(() => new BridgeClient(bridge.port).request({ cmd: 'ping' }), /invalid JSON/);
  } finally {
    await bridge.close();
  }
});

test('a silent bridge hits the timeout instead of hanging', async () => {
  const bridge = await fakeBridge(() => null);
  try {
    await assert.rejects(() => new BridgeClient(bridge.port).request({ cmd: 'ping' }, 300), /timeout|closed/);
  } finally {
    await bridge.close();
  }
});

test('the token is attached when one is configured', async () => {
  const bridge = await fakeBridge(() => JSON.stringify({ ok: true }));
  try {
    const client = new BridgeClient(bridge.port, '127.0.0.1', 'secret-token');
    await client.request({ cmd: 'ping' });
    assert.equal(JSON.parse(bridge.received[0]).token, 'secret-token');
  } finally {
    await bridge.close();
  }
});
