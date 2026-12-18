'use strict';
const assert = require('assert');
const os = require('os');
const { test, testSignal } = require('./lib');
const PCM = require('../pcm');

const hostLE = os.endianness() === 'LE';

test('pcm: the typed-array byte order matches os.endianness()', () => {
    const viaArrays = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
    assert.strictEqual(viaArrays, hostLE);
    return `${os.endianness()} CPU`;
});

test('pcm: both code paths read and write s16le correctly', () => {
    const bytes = testSignal(5000);
    // An odd offset into a bigger buffer, like a chunk cut from a stream.
    const big = Buffer.concat([Buffer.from([7]), bytes, Buffer.from([9, 9, 9])]);
    const slice = big.subarray(1, 1 + bytes.length);
    const want = [];
    for (let i = 0; i < bytes.length; i += 2) want.push(bytes.readInt16LE(i));
    // The direct path is only right on a little-endian CPU; the byte-by-byte one anywhere.
    const paths = hostLE ? [PCM.makePcm(true), PCM.makePcm(false)] : [PCM.makePcm(false)];
    for (const p of paths) {
        const arr = p.fromLE(slice);
        assert.ok(arr instanceof Int16Array);
        assert.deepStrictEqual(Array.from(arr), want, `fromLE, littleEndian=${p.littleEndian}`);
        assert.ok(p.toLE(arr).equals(bytes), `toLE, littleEndian=${p.littleEndian}`);
        assert.ok(p.toLE(arr, 100).equals(bytes.subarray(0, 200)), `toLE count, littleEndian=${p.littleEndian}`);
        const sub = arr.subarray(10, 20); // a view with a byteOffset
        assert.ok(p.toLE(sub).equals(bytes.subarray(20, 40)), `toLE of a subarray, littleEndian=${p.littleEndian}`);
    }
});

test('pcm: the server picked the right path for this CPU', () => {
    if (process.argv.includes('--be-path')) return 'big-endian path forced by --be-path';
    assert.strictEqual(PCM.littleEndian, hostLE);
});
