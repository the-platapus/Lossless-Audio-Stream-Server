'use strict';
// A tiny test runner with no dependencies, so the same tests run on any Node and CPU,
// emulated ones included.
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tests = [];
class Skip extends Error {}

function test(name, fn) {
    tests.push({ name, fn });
}

function skip(why) {
    throw new Skip(why);
}

async function run() {
    let failed = 0;
    let skipped = 0;
    for (const t of tests) {
        const start = Date.now();
        try {
            const note = await t.fn();
            console.log(`  ✔ ${t.name}${note ? ` (${note})` : ''} [${Date.now() - start} ms]`);
        } catch (err) {
            if (err instanceof Skip) {
                skipped++;
                console.log(`  - ${t.name}: skipped, ${err.message}`);
            } else {
                failed++;
                console.log(`  ✘ ${t.name}\n      ${String(err && err.stack || err).split('\n').join('\n      ')}`);
            }
        }
    }
    console.log(`${tests.length - failed - skipped} passed, ${failed} failed, ${skipped} skipped`);
    return failed;
}

// Whether a command-line tool runs here.
const found = {};
function has(cmd) {
    if (!(cmd in found)) {
        const r = spawnSync(cmd, ['-version'], { stdio: 'ignore' });
        found[cmd] = !r.error && r.status === 0;
    }
    return found[cmd];
}

let tmp = null;
function tmpDir() {
    if (!tmp) tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lass-test-'));
    return tmp;
}
function cleanup() {
    if (!tmp) return;
    if (fs.rmSync) fs.rmSync(tmp, { recursive: true, force: true });
    else fs.rmdirSync(tmp, { recursive: true }); // Node 12 and 13
}

// A deterministic stereo test signal as s16le bytes, written byte by byte so it is the same
// on every CPU: tones, noise, full-scale extremes and a silent stretch.
function testSignal(frames, seed = 1, quiet = false) {
    let x = seed >>> 0;
    const rand = () => {
        x ^= x << 13; x >>>= 0;
        x ^= x >>> 17;
        x ^= x << 5; x >>>= 0;
        return x / 4294967296;
    };
    const buf = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) {
        const t = i / 44100;
        let l = 9000 * Math.sin(2 * Math.PI * 220 * t) + 3000 * Math.sin(2 * Math.PI * 1234 * t) + 1500 * (rand() - 0.5);
        let r = 7000 * Math.sin(2 * Math.PI * 330 * t + 1) + 4000 * (rand() - 0.5);
        if (quiet) { l /= 16; r /= 16; } // compresses well: small ALAC packets
        else if (i % 9973 < 40) { l = i % 2 ? 32767 : -32768; r = -l - 1; } // extremes catch sign and byte-order slips
        if (i % 44100 > 30000 && i % 44100 < 31000) { l = 0; r = 0; }   // silence
        if (i === 0) { l = 1234; r = -4321; }                           // sound from the very first frame
        buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(l))), i * 4);
        buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(r))), i * 4 + 2);
    }
    return buf;
}

function wavFile(pcm, rate = 44100, channels = 2) {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0);
    h.writeUInt32LE(36 + pcm.length, 4);
    h.write('WAVE', 8);
    h.write('fmt ', 12);
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(channels, 22);
    h.writeUInt32LE(rate, 24);
    h.writeUInt32LE(rate * channels * 2, 28);
    h.writeUInt16LE(channels * 2, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36);
    h.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([h, pcm]);
}

// Index of the first byte where a and b differ, or -1.
function firstDiff(a, b) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
    return a.length === b.length ? -1 : n;
}

// Packets of an ALAC .m4a, with the decoder setup (magic cookie) FFmpeg wrote.
function alacPackets(file) {
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_streams',
        '-show_packets', '-show_data', '-of', 'json', file], { maxBuffer: 1 << 30 }));
    const hex = probe.streams[0].extradata.split('\n')
        .map(l => l.replace(/^[0-9a-f]+:\s*/, '').slice(0, 39).replace(/\s/g, '')).join('');
    const data = fs.readFileSync(file);
    return {
        cookie: Buffer.from(hex, 'hex'),
        packets: probe.packets.map(p => ({ data: data.subarray(+p.pos, +p.pos + +p.size) })),
    };
}

// Stereo s16le as ALAC packets of `frameLength` frames, stored verbatim (ALAC's uncompressed
// "escape" frames). The same size as what iPhones send (352 frames), and needs no encoder.
function alacVerbatimPackets(s16le, frameLength = 352) {
    const packets = [];
    const total = s16le.length / 4;
    for (let start = 0; start < total; start += frameLength) {
        const n = Math.min(frameLength, total - start);
        const partial = n < frameLength;
        const bytes = Buffer.alloc(Math.ceil((3 + 4 + 12 + 4 + (partial ? 32 : 0) + n * 32 + 3) / 8));
        let pos = 0;
        const put = (value, bits) => {
            for (let b = bits - 1; b >= 0; b--, pos++) {
                if ((value >>> b) & 1) bytes[pos >> 3] |= 0x80 >> (pos & 7);
            }
        };
        put(1, 3);                        // channel pair element
        put(0, 4);                        // element instance
        put(0, 12);                       // unused
        put((partial ? 8 : 0) | 1, 4);    // partial frame flag, no shift, escape (verbatim)
        if (partial) put(n, 32);
        for (let i = 0; i < n * 2; i++) put(s16le.readInt16LE((start * 2 + i) * 2) & 0xffff, 16);
        put(7, 3);                        // end
        packets.push({ data: bytes, frames: n });
    }
    return packets;
}

// The SDP fmtp line AirPlay senders give for an ALAC setup (magic cookie): frame length,
// version, bit depth, rice pb, mb, kb, channels, max run, max frame bytes, bit rate, rate.
function fmtpFromCookie(cookie) {
    let c = cookie;
    if (c.length >= 36 && c.toString('latin1', 4, 8) === 'alac') c = c.subarray(12); // MP4 atom header
    return [c.readUInt32BE(0), c[4], c[5], c[6], c[7], c[8], c[9], c.readUInt16BE(10),
        c.readUInt32BE(12), c.readUInt32BE(16), c.readUInt32BE(20)].join(' ');
}

module.exports = {
    test, skip, run, has, tmpDir, cleanup, testSignal, wavFile, firstDiff,
    alacPackets, alacVerbatimPackets, fmtpFromCookie,
};
