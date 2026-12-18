'use strict';
// alac.js against FFmpeg: encode with FFmpeg's ALAC encoder, decode each packet with alac.js
// and compare with FFmpeg's own decode, byte for byte. Needs ffmpeg and ffprobe on PATH.
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { test, skip, has, tmpDir, testSignal, wavFile, firstDiff } = require('./lib');
const { AlacDecoder } = require('../alac');
const PCM = require('../pcm');

// Packets of an ALAC .m4a, with the decoder setup (magic cookie) FFmpeg wrote.
function alacPackets(file) {
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_streams',
        '-show_packets', '-show_data', '-of', 'json', file], { maxBuffer: 1 << 30 }));
    const hex = probe.streams[0].extradata.split('\n')
        .map(l => l.replace(/^[0-9a-f]+:\s*/, '').slice(0, 39).replace(/\s/g, '')).join('');
    const data = fs.readFileSync(file);
    return {
        cookie: Buffer.from(hex, 'hex'),
        packets: probe.packets.map(p => ({
            data: data.subarray(+p.pos, +p.pos + +p.size),
            frames: Math.round(+p.duration_time * 44100),
        })),
    };
}

function encode(name, input, args, channels = 2) {
    const dir = tmpDir();
    const wav = path.join(dir, `${name}.wav`);
    const m4a = path.join(dir, `${name}.m4a`);
    fs.writeFileSync(wav, input);
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', wav, '-ac', String(channels), '-c:a', 'alac', '-sample_fmt', 's16p', ...args, m4a]);
    const ref = execFileSync('ffmpeg', ['-v', 'error', '-i', m4a, '-f', 's16le', '-'], { maxBuffer: 1 << 30 });
    return { m4a, ref };
}

// FFmpeg's encoder always makes 4096-frame packets (iPhones send 352); the decoder takes its
// packet length from the setup either way, and partial packets are covered by the odd length.
const cases = [
    ['music', testSignal(3 * 44100, 1), []],
    ['prediction order 30', testSignal(44100, 3), ['-min_prediction_order', '20', '-max_prediction_order', '30']],
    ['prediction order 1', testSignal(44100, 2), ['-min_prediction_order', '1', '-max_prediction_order', '1']],
    ['loud noise (escape codes)', loudNoise(2 * 44100), []],
    ['odd length (partial last packet)', testSignal(44100 + 133, 4), []],
];

function loudNoise(frames) {
    const b = Buffer.alloc(frames * 4);
    let x = 99;
    for (let i = 0; i < frames * 2; i++) {
        x = (x * 1103515245 + 12345) >>> 0;
        b.writeInt16LE((x >>> 16) - 32768, i * 2);
    }
    return b;
}

for (const [name, pcm, args] of cases) {
    test(`alac: ${name} decodes bit-exact`, () => {
        if (!has('ffmpeg') || !has('ffprobe')) skip('no ffmpeg/ffprobe');
        const { m4a, ref } = encode(name.replace(/\W+/g, '_'), wavFile(pcm), args);
        const { cookie, packets } = alacPackets(m4a);
        const dec = AlacDecoder.fromCookie(cookie);
        const t0 = process.hrtime();
        const got = Buffer.concat(packets.map(p => PCM.toLE(dec.decode(p.data))));
        const [s, ns] = process.hrtime(t0);
        const d = firstDiff(got, ref);
        assert.strictEqual(d, -1, `differs from FFmpeg at byte ${d} (${got.length} vs ${ref.length} bytes)`);
        assert.ok(ref.equals(pcm), 'FFmpeg round trip lost data'); // ALAC is lossless: back to the source
        const audioS = pcm.length / 4 / 44100;
        return `${packets.length} packets, decoded at ${(audioS / (s + ns / 1e9)).toFixed(0)}x real time`;
    });
}

test('alac: mono decodes bit-exact to both channels', () => {
    if (!has('ffmpeg') || !has('ffprobe')) skip('no ffmpeg/ffprobe');
    const { m4a, ref } = encode('mono', wavFile(testSignal(44100, 5)), [], 1);
    const { cookie, packets } = alacPackets(m4a);
    const dec = AlacDecoder.fromCookie(cookie);
    const got = Buffer.concat(packets.map(p => PCM.toLE(dec.decode(p.data))));
    assert.strictEqual(got.length, ref.length * 2);
    for (let i = 0; i < ref.length / 2; i++) {
        const v = ref.readInt16LE(i * 2);
        if (got.readInt16LE(i * 4) !== v || got.readInt16LE(i * 4 + 2) !== v) {
            assert.fail(`sample ${i}: got ${got.readInt16LE(i * 4)}/${got.readInt16LE(i * 4 + 2)}, want ${v}`);
        }
    }
});
