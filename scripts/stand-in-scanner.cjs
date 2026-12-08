#!/usr/bin/env node
/**
 * A stand-in virus scanner for the real-backend browser tests, never for a deployed site: it speaks
 * the part of clamd's protocol the backend uses (zPING, zINSTREAM), so uploads go through the real
 * scan path. A file containing the EICAR test string is reported infected; anything else is clean.
 *
 * A small HTTP control port lets a test take the scanner down and bring it back, to check that
 * uploads accepted while it is down are flagged, shown on System health, and scanned once it
 * answers again:
 *   POST /down   refuse every connection (as an unreachable clamd)
 *   POST /up     answer again
 *   GET  /state  {"up": true|false}
 *
 * Usage: node scripts/stand-in-scanner.cjs [scanPort] [controlPort]   (default 3310 3311)
 */
const net = require('node:net');
const http = require('node:http');

const EICAR = 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE';

/** The reply to one complete request, or null while more bytes are expected. */
function replyTo(buffer) {
  if (buffer.length >= 6 && buffer.subarray(0, 6).toString('latin1') === 'zPING\0') return 'PONG\0';
  const command = 'zINSTREAM\0';
  if (buffer.length < command.length || buffer.subarray(0, command.length).toString('latin1') !== command) {
    return buffer.length >= command.length ? 'UNKNOWN COMMAND\0' : null;
  }
  // Length-prefixed chunks, ended by a zero-length chunk.
  let offset = command.length;
  const chunks = [];
  for (;;) {
    if (buffer.length < offset + 4) return null;
    const size = buffer.readUInt32BE(offset);
    offset += 4;
    if (size === 0) break;
    if (buffer.length < offset + size) return null;
    chunks.push(buffer.subarray(offset, offset + size));
    offset += size;
  }
  return Buffer.concat(chunks).toString('latin1').includes(EICAR) ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0';
}

function serve(scanPort = 3310, controlPort = 3311) {
  let up = true;
  const scanner = net.createServer(socket => {
    if (!up) return void socket.destroy();
    let received = Buffer.alloc(0);
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
      const reply = replyTo(received);
      if (reply !== null) socket.end(reply);
    });
    socket.on('error', () => socket.destroy());
  });
  const control = http.createServer((req, res) => {
    if (req.method === 'POST' && (req.url === '/down' || req.url === '/up')) up = req.url === '/up';
    else if (!(req.method === 'GET' && req.url === '/state')) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ up }));
  });
  scanner.listen(scanPort, '127.0.0.1');
  control.listen(controlPort, '127.0.0.1', () => console.log(`Stand-in scanner on 127.0.0.1:${scanPort}, control on http://127.0.0.1:${controlPort}`));
  return { scanner, control };
}

if (require.main === module) serve(Number(process.argv[2] || 3310), Number(process.argv[3] || 3311));

module.exports = { replyTo, serve, EICAR };
