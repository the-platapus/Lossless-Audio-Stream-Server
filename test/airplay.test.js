'use strict';
// AirPlay end to end, in-process: a test sender streams to the real receiver, which feeds the
// real Synced Mode hub; the hub's chunks must hold the sent audio sample for sample.
// Runs in real time (about 7 s per case). No mDNS, so nothing shows up on the LAN.
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, skip, has, tmpDir, testSignal, wavFile, alacPackets, fmtpFromCookie } = require('./lib');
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

async function roundTrip(codec, encrypt) {
    const r = await setup();
    const pcm = testSignal(3 * 44100, codec === 'alac' ? 11 : 12);
    let packets = sender.pcmPackets(pcm);
    let fmtp = null;
    if (codec === 'alac') {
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
    await sender.send({ port: r.port, codec, packets, fmtp, encrypt });
    const got = Buffer.concat(r.chunks.slice(from));
    const at = got.indexOf(pcm.subarray(0, 64));
    if (at < 0 || !got.subarray(at, at + pcm.length).equals(pcm)) {
        throw new Error(`hub output does not match what was sent (start ${at === -1 ? 'not found' : `at byte ${at}`})\n` +
            r.logs.slice(-15).join('\n'));
    }
    return `${packets.length} packets${fmtp ? ` (fmtp ${fmtp})` : ''}, all ${pcm.length / 4} frames identical`;
}

test('airplay: plain PCM sender → hub is bit-exact', () => roundTrip('pcm', false));

test('airplay: encrypted ALAC sender → hub is bit-exact', () => {
    if (!has('ffmpeg') || !has('ffprobe')) skip('no ffmpeg/ffprobe');
    return roundTrip('alac', true);
});
