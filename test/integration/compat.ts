import mineflayer from 'mineflayer';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import protocol from 'minecraft-protocol';
import { defaultConfig } from '../../src/config/schema.js';
import { clientVersion, detectServer, translated } from '../../src/connection/compatibility.js';
import { startProxy } from '../../src/connection/viaproxy.js';

function varInt(n: number) {
  const bytes = [];
  do {
    const next = n & 127;
    n >>>= 7;
    bytes.push(n ? next | 128 : next);
  } while (n);
  return Buffer.from(bytes);
}

for (const [release, id] of translated) {
  const handshakes: number[] = [];

  let acknowledged = false;
  // Minimal server fixture through login acknowledgement, before world configuration.
  const backend = createServer((socket) => {
    let pending: Buffer = Buffer.alloc(0);
    let state = 'handshake';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length && pending.length > pending[0]!) {
        // All requests in this fixture use single-byte frame lengths.
        const frame = pending.subarray(1, 1 + pending[0]!);
        pending = pending.subarray(1 + pending[0]!);
        if (state === 'handshake') {
          handshakes.push((frame[1]! & 127) | (frame[2]! << 7));
          state = frame.at(-1) === 1 ? 'status' : 'login';
        } else if (state === 'status') {
          const status = Buffer.from(
            JSON.stringify({
              version: { name: release, protocol: id },
              players: { online: 0, max: 10 },
              description: { text: 'BlockSmith compatibility test' },
            }),
          );
          const body = Buffer.concat([Buffer.from([0]), varInt(status.length), status]);
          socket.write(Buffer.concat([varInt(body.length), body]));
          state = 'ping';
        } else if (state === 'ping') {
          socket.end(Buffer.concat([varInt(frame.length), frame]));
          return;
        } else if (state === 'login') {
          assert.equal(frame[0], 0);
          const name = Buffer.from('BlockSmith');
          assert.equal(frame.subarray(2, 2 + name.length).toString(), name.toString());
          const success = Buffer.concat([
            Buffer.from([2]),
            Buffer.alloc(16, 1),
            varInt(name.length),
            name,
            Buffer.from([0]),
            Buffer.alloc(16, 2),
            Buffer.alloc(id >= 778 ? 1 : 0),
          ]);
          socket.write(Buffer.concat([varInt(success.length), success]));
          state = 'ack';
        } else {
          socket.removeAllListeners('data');
          acknowledged = frame[0] === 3;
          socket.end();
          return;
        }
      }
    });
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const address = backend.address();
  assert(address && typeof address !== 'string');
  const config = {
    ...defaultConfig.connection,
    host: '127.0.0.1',
    port: address.port,
    version: release,
    transport: 'viaproxy' as const,
    proxyPort: 25468,
  };
  try {
    assert.equal((await detectServer(config)).release, release);
    const proxy = await startProxy(config, release);
    try {
      const result = await protocol.ping({
        host: '127.0.0.1',
        port: config.proxyPort,
        version: clientVersion,
        closeTimeout: 6000,
        noPongTimeout: 1000,
      });
      console.log(release, result.version, handshakes);
      assert.equal(handshakes.at(-1), id);
      assert.equal(typeof result.version === 'object' && result.version.protocol, 775);
      const client = mineflayer.createBot({
        host: '127.0.0.1',
        port: config.proxyPort,
        username: 'BlockSmith',
        version: clientVersion,
        auth: 'offline',
      });
      client.on('error', () => {});
      const changed = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 7000);
        client.once('end', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      client.end();
      assert(changed);
      assert.equal(acknowledged, true, 'expected login acknowledgement');
      assert.equal(handshakes.length, 3);
      assert.equal(handshakes.at(-1), id);
      console.log('PASS ' + release + ' status and offline login acknowledgement');
    } finally {
      proxy.stop();
      if (proxy.child.exitCode === null && !proxy.child.signalCode) await once(proxy.child, 'exit');
    }
  } finally {
    backend.close();
  }
}
