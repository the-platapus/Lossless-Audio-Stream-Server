'use strict';
// The Cast speaker stream: hub chunks in, WAV out. At speed 1 the samples must come out
// untouched, little-endian, whatever the CPU.
const assert = require('assert');
const { performance } = require('perf_hooks');
const { test, testSignal, firstDiff } = require('./lib');
const { CastOutput } = require('../cast');

test('cast: WAV stream to a speaker carries the samples untouched', () => {
    const manager = {
        hub: { settings: { rate: 44100 }, addTap: () => true, removeTap: () => {} },
        trimFor: () => 0,
        log: () => {},
    };
    const out = new CastOutput(manager, { id: 'test', name: 'Test speaker', ip: '127.0.0.1', port: 1 });
    const written = [];
    const res = {
        writableLength: 0,
        socket: null,
        writeHead() {},
        write(b) { written.push(Buffer.from(b)); return true; },
        on() {},
        end() {},
    };
    const frames = 4096;
    const pcm = testSignal(frames * 6, 7);
    const t = performance.now() + 5000; // all of it due in the future, so none is dropped as stale
    const chunk = k => ({ epoch: 1, seq: k, playAt: t + k * frames / 44.1, pcm: pcm.subarray(k * frames * 4, (k + 1) * frames * 4) });
    out.onChunk(chunk(0));
    out.onChunk(chunk(1));
    out.attachStream({ method: 'GET', headers: {} }, res);
    for (let k = 2; k < 6; k++) out.onChunk(chunk(k));
    const all = Buffer.concat(written);
    assert.strictEqual(all.toString('latin1', 0, 4), 'RIFF');
    assert.strictEqual(all.readUInt32LE(24), 44100);
    const body = all.subarray(44);
    const d = firstDiff(body, pcm);
    assert.strictEqual(d, -1, `differs at byte ${d} (${body.length} vs ${pcm.length} bytes)`);
});

test('cast: resampled stream (speaker clock correction) keeps the waveform', () => {
    const PCM = require('../pcm');
    const manager = {
        hub: { settings: { rate: 44100 }, addTap: () => true, removeTap: () => {} },
        trimFor: () => 0,
        log: () => {},
    };
    const out = new CastOutput(manager, { id: 'test2', name: 'Test speaker', ip: '127.0.0.1', port: 1 });
    // A pure 440 Hz tone, left and right in opposite phase.
    const frames = 4096;
    const pcm = Buffer.alloc(frames * 3 * 4);
    const wave = pos => 20000 * Math.sin(2 * Math.PI * 440 * pos / 44100);
    for (let i = 0; i < frames * 3; i++) {
        pcm.writeInt16LE(Math.round(wave(i)), i * 4);
        pcm.writeInt16LE(-Math.round(wave(i)), i * 4 + 2);
    }
    const t = performance.now() + 5000;
    for (let k = 0; k < 3; k++) {
        out.onChunk({ epoch: 1, seq: k, playAt: t + k * frames / 44.1, pcm: pcm.subarray(k * frames * 4, (k + 1) * frames * 4) });
    }
    const ratio = 1.001; // the largest correction it makes
    const bytes = PCM.toLE(out.render(ratio)); // what pump() sends
    let worst = 0;
    for (let j = 0; j < bytes.length / 4; j++) {
        const want = wave(j * ratio);
        worst = Math.max(worst, Math.abs(bytes.readInt16LE(j * 4) - want), Math.abs(bytes.readInt16LE(j * 4 + 2) + want));
    }
    assert.ok(worst < 8, `resampled audio is off by up to ${worst.toFixed(0)}`);
    return `worst error ${worst.toFixed(2)} of 20000`;
});
