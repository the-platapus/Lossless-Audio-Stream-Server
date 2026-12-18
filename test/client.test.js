'use strict';
// The Synced Mode player (public/sync-client.js) parses the hub's little-endian packets with
// readLE(); check it against packets laid out exactly as sync.js writes them.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, testSignal } = require('./lib');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sync-client.js'), 'utf8');
const fnText = src.match(/\r?\n    function readLE\([\s\S]*?\r?\n    }\r?\n/); // Windows checkouts use CRLF
const readLE = fnText && new Function(`${fnText[0]}; return readLE;`)();
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

// A packet as SyncHub.emitChunk lays it out, in either byte order.
function packet(order, playAt, seq, epoch, pcm) {
    const n = pcm.length / 4;
    const b = Buffer.alloc(16 + pcm.length);
    b[`writeDouble${order}`](playAt, 0);
    b[`writeUInt32${order}`](seq, 8);
    b[`writeUInt16${order}`](epoch, 12);
    b[`writeUInt16${order}`](n, 14);
    for (let i = 0; i < pcm.length; i += 2) b[`writeInt16${order}`](pcm.readInt16LE(i), 16 + i);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); // an ArrayBuffer, like a WebSocket message
}

function parse(buf, little) {
    const head = readLE(buf, 12, Uint16Array, 2, 2, little);
    return {
        playAt: readLE(buf, 0, Float64Array, 8, 1, little)[0],
        seq: readLE(buf, 8, Uint32Array, 4, 1, little)[0],
        epoch: head[0],
        n: head[1],
        pcm: Array.from(readLE(buf, 16, Int16Array, 2, head[1] * 2, little)),
    };
}

test('client: readLE is in sync-client.js and finds the CPU byte order', () => {
    assert.ok(readLE, 'readLE() not found in public/sync-client.js');
    assert.strictEqual(LITTLE, os.endianness() === 'LE');
});

test('client: packets parse right on this CPU and, simulated, on the other byte order', () => {
    const pcm = testSignal(4096);
    const want = { playAt: 1234567.891, seq: 4000000123, epoch: 65001, n: 4096, pcm: [] };
    for (let i = 0; i < pcm.length; i += 2) want.pcm.push(pcm.readInt16LE(i));
    // This CPU reading the real (little-endian) packet.
    assert.deepStrictEqual(parse(packet('LE', want.playAt, want.seq, want.epoch, pcm), LITTLE), want);
    // The other code path: a CPU of the opposite byte order sees each value's bytes reversed,
    // which on this one is a big-endian packet.
    assert.deepStrictEqual(parse(packet('BE', want.playAt, want.seq, want.epoch, pcm), !LITTLE), want);
});

test('client: sync-client.js is still ES5 around the new code', () => {
    // Old iOS Safari would refuse the whole file over one arrow function or let.
    for (const bad of [/=>/, /\blet\s/, /\bconst\s/, /`/, /\bclass\s/]) {
        assert.ok(!bad.test(src), `found ${bad} in sync-client.js`);
    }
});
