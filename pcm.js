'use strict';
// 16-bit PCM between little-endian bytes (what FFmpeg, WAV and every listener use) and
// Int16Array samples. Typed arrays use the CPU's own byte order, so on a big-endian CPU
// (MIPS, PowerPC, s390x) a plain view of the bytes would swap every sample. Little-endian
// CPUs (x86, ARM, RISC-V, little-endian MIPS) keep the fast path: a straight copy.

const os = require('os');

function makePcm(littleEndian) {
    return {
        littleEndian,

        // The samples in s16le bytes `buf` (a Buffer), as a new Int16Array.
        fromLE(buf) {
            const n = buf.length >> 1;
            if (littleEndian) return new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + n * 2));
            const out = new Int16Array(n);
            for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2);
            return out;
        },

        // The first `count` samples of Int16Array `arr` as a new s16le Buffer.
        toLE(arr, count = arr.length) {
            if (littleEndian) return Buffer.from(arr.buffer.slice(arr.byteOffset, arr.byteOffset + count * 2));
            const out = Buffer.allocUnsafe(count * 2);
            for (let i = 0; i < count; i++) out.writeInt16LE(arr[i], i * 2);
            return out;
        },
    };
}

// One shared object: the tests swap in the big-endian path with Object.assign to run it on
// any CPU.
module.exports = Object.assign(makePcm(os.endianness() === 'LE'), { makePcm });
