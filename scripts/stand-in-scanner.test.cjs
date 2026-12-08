'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { replyTo, serve, EICAR } = require('./stand-in-scanner.cjs');

const stream = text => {
  const body = Buffer.from(text, 'latin1');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([Buffer.from('zINSTREAM\0'), size, body, Buffer.alloc(4)]);
};

test('answers a ping, a clean file and an infected one as clamd does', () => {
  assert.equal(replyTo(Buffer.from('zPING\0')), 'PONG\0');
  assert.equal(replyTo(stream('a leaf photo')), 'stream: OK\0');
  assert.equal(replyTo(stream(`X5O!P%@AP ${EICAR}`)), 'stream: Eicar-Test-Signature FOUND\0');
});

test('waits for the whole stream before answering', () => {
  const full = stream('a leaf photo');
  assert.equal(replyTo(full.subarray(0, full.length - 2)), null);
});

test('the backend scan client gets the answers, and nothing while the scanner is down', async () => {
  const { scanner, control } = serve(0, 0);
  await new Promise(resolve => scanner.once('listening', resolve));
  await new Promise(resolve => (control.listening ? resolve() : control.once('listening', resolve)));
  const scanPort = scanner.address().port;
  const controlPort = control.address().port;
  const ask = request => new Promise(resolve => {
    const socket = net.connect(scanPort, '127.0.0.1', () => socket.write(request));
    let reply = '';
    socket.on('data', chunk => { reply += chunk; });
    socket.on('close', () => resolve(reply));
    socket.on('error', () => resolve('refused'));
  });
  try {
    assert.equal(await ask(stream('clean')), 'stream: OK\0');
    await fetch(`http://127.0.0.1:${controlPort}/down`, { method: 'POST' });
    assert.equal(await ask(Buffer.from('zPING\0')), '');
    await fetch(`http://127.0.0.1:${controlPort}/up`, { method: 'POST' });
    assert.equal(await ask(Buffer.from('zPING\0')), 'PONG\0');
  } finally {
    scanner.close();
    control.close();
  }
});
