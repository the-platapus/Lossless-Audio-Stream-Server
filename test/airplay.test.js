'use strict';
// AirPlay end to end, in-process: a test sender streams to the real receiver, which feeds the
// real Synced Mode hub; the hub's chunks must hold the sent audio sample for sample.
// Runs in real time (about 7 s per case). No mDNS, so nothing shows up on the LAN.
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, skip, has, tmpDir, testSignal, wavFile, alacPackets, alacVerbatimPackets, fmtpFromCookie } = require('./lib');
const { AirPlayReceiver } = require('../airplay');
const { SyncHub } = require('../sync');
const sender = require('./raop-sender');

let rig = null;

function freePort() {
    return new Promise(resolve => {
        const s = net.createServer();
        s.listen(0, '127.0.0.1', () => {
            const { port } = s.address();
            s.close(() => resolve(port));
        });
    });
}

async function setup() {
    if (rig) return rig;
    const port = await freePort();
    const logs = [];
    const config = {
        selectedDevice: null, // no capture device: AirPlay is the input
        airplay: { enabled: true, port, name: 'LASS Test' },
        chimes: { enabled: false },
        sync: { delayMs: 1000 },
    };
    const log = m => logs.push(m);
    const rx = new AirPlayReceiver({ loadConfig: () => config, log, leadMs: () => 1000, advertise: false });
    rx.start();
    await new Promise(r => setTimeout(r, 200));
    const hub = new SyncHub({ loadConfig: () => config, log, airplay: rx });
    const chunks = [];
    assert.ok(hub.addTap(c => chunks.push(Buffer.from(c.pcm))), 'hub did not start on AirPlay');
    rig = { port, rx, hub, chunks, logs };
    return rig;
}

// kind: 'pcm' (L16, 352 frames), 'alac' (352-frame ALAC packets, as iPhones send) or
// 'alac-ffmpeg' (FFmpeg-compressed ALAC, 4096-frame packets; a quiet signal keeps them under
// 9 KB, since macOS won't pass bigger UDP datagrams by default).
async function roundTrip(kind, encrypt) {
    const r = await setup();
    const pcm = testSignal(3 * 44100, { pcm: 12, alac: 11, 'alac-ffmpeg': 13 }[kind], kind === 'alac-ffmpeg');
    let packets;
    let fmtp = null;
    if (kind === 'pcm') {
        packets = sender.pcmPackets(pcm);
    } else if (kind === 'alac') {
        packets = alacVerbatimPackets(pcm, 352);
        fmtp = '352 0 16 40 10 14 2 255 0 0 44100';
    } else {
        const dir = tmpDir();
        fs.writeFileSync(path.join(dir, 'send.wav'), wavFile(pcm));
        const m4a = path.join(dir, 'send.m4a');
        execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', path.join(dir, 'send.wav'), '-c:a', 'alac', '-sample_fmt', 's16p', m4a]);
        // Announce the setup FFmpeg actually encoded with, as a real sender would.
        const alac = alacPackets(m4a);
        fmtp = fmtpFromCookie(alac.cookie);
        const frameLength = Number(fmtp.split(' ')[0]);
        const total = pcm.length / 4;
        packets = alac.packets.map((p, i) => ({ data: p.data, frames: Math.min(frameLength, total - i * frameLength) }));
        assert.strictEqual(packets.length, Math.ceil(total / frameLength), 'unexpected ALAC packet count');
    }
    const from = r.chunks.length;
    const stats = await sender.send({ port: r.port, codec: kind === 'pcm' ? 'pcm' : 'alac', packets, fmtp, encrypt });
    const got = Buffer.concat(r.chunks.slice(from));
    const at = got.indexOf(pcm.subarray(0, 64));
    if (at < 0 || !got.subarray(at, at + pcm.length).equals(pcm)) {
        throw new Error(`hub output does not match what was sent (start ${at === -1 ? 'not found' : `at byte ${at}`}); ` +
            `largest packet ${stats.largest} bytes, socket errors: ${stats.errors.join('; ') || 'none'}\n` +
            r.logs.slice(-15).join('\n'));
    }
    return `${packets.length} packets up to ${stats.largest} bytes, all ${pcm.length / 4} frames identical`;
}

test('airplay: plain PCM sender → hub is bit-exact', () => roundTrip('pcm', false));

test('airplay: encrypted ALAC sender (352-frame packets, like an iPhone) → hub is bit-exact', () => roundTrip('alac', true));

test('airplay: encrypted FFmpeg-compressed ALAC sender → hub is bit-exact', () => {
    if (!has('ffmpeg') || !has('ffprobe')) skip('no ffmpeg/ffprobe');
    return roundTrip('alac-ffmpeg', true);
});
