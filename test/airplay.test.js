'use strict';
// AirPlay end to end, in-process: a test sender streams to the real receiver, which feeds the
// real Synced Mode hub; the hub's chunks must hold the sent audio sample for sample.
// Runs in real time (about 7 s per case). No mDNS, so nothing shows up on the LAN.
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, skip, has, tmpDir, testSignal, wavFile } = require('./lib');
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
    let frameLength = 352;
    if (codec === 'alac') {
        const dir = tmpDir();
        fs.writeFileSync(path.join(dir, 'send.wav'), wavFile(pcm));
        const m4a = path.join(dir, 'send.m4a');
        execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', path.join(dir, 'send.wav'), '-c:a', 'alac', '-sample_fmt', 's16p', m4a]);
        const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_packets', '-of', 'json', m4a], { maxBuffer: 1 << 30 }));
        const file = fs.readFileSync(m4a);
        // FFmpeg's encoder makes 4096-frame packets; the last one holds what's left.
        const total = pcm.length / 4;
        packets = probe.packets.map((p, i) => ({
            data: file.subarray(+p.pos, +p.pos + +p.size),
            frames: Math.min(4096, total - i * 4096),
        }));
        assert.strictEqual(packets.length, Math.ceil(total / 4096), 'unexpected ALAC packet count');
        frameLength = 4096;
    }
    const from = r.chunks.length;
    await sender.send({ port: r.port, codec, packets, frameLength, encrypt });
    const got = Buffer.concat(r.chunks.slice(from));
    const at = got.indexOf(pcm.subarray(0, 64));
    if (at < 0 || !got.subarray(at, at + pcm.length).equals(pcm)) {
        throw new Error(`hub output does not match what was sent (start ${at === -1 ? 'not found' : `at byte ${at}`})\n` +
            r.logs.slice(-15).join('\n'));
    }
    return `${packets.length} packets, all ${pcm.length / 4} frames identical`;
}

test('airplay: plain PCM sender → hub is bit-exact', () => roundTrip('pcm', false));

test('airplay: encrypted ALAC sender → hub is bit-exact', () => {
    if (!has('ffmpeg') || !has('ffprobe')) skip('no ffmpeg/ffprobe');
    return roundTrip('alac', true);
});
