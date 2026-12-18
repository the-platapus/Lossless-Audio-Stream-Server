'use strict';
// A minimal AirPlay 1 (RAOP) sender for tests: streams packets in real time to a receiver on
// 127.0.0.1, the way iTunes and iOS do (NTP timing, sync packets, optional AES encryption).
const net = require('net');
const dgram = require('dgram');
const crypto = require('crypto');
const { performance } = require('perf_hooks');

const LATENCY = 88200; // frames: 2 s
const NTP_BASE = performance.timeOrigin + 2208988800000;
const ntpNow = () => performance.now() + NTP_BASE;
// The AirPort Express public key: senders encrypt the stream key to it.
const AIRPORT_PUB = [
    '-----BEGIN PUBLIC KEY-----',
    'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA59dE8qLieItsH1WgjrcF',
    'RKj6eUWqi+bGLOX1HL3U3GhC/j0Qg90u3sG/1CUtwC5vOYvfDmFI6oSFXi5ELabW',
    'JmT2dKHzBJKa3k9ok+8t9ucRqMd6DZHJ2YCCLlDRKSKv6kDqnw4UwPdpOMXziC/A',
    'Mj3Z/lUVX1G7WSHCAWKf1zNS1eLvqr+boEjXuBOitnZ/bDzPHrTOZz0Dew0uowxf',
    '/+sG+NCK3eQJVxqcaJ/vEHKIVd2M+5qL71yJQ+87X6oV3eaYvt3zWZYD6z5vYTcr',
    'tij2VZ9Zmni/UAaHqn9JdsBWLUEpVviYnhimNVvYFZeCXg/IdTQ+x4IRdiXNv5hE',
    'ewIDAQAB',
    '-----END PUBLIC KEY-----',
].join('\n');

function writeNtp(b, o, ms) {
    const s = Math.floor(ms / 1000);
    b.writeUInt32BE(s >>> 0, o);
    b.writeUInt32BE(Math.floor((ms / 1000 - s) * 4294967296) >>> 0, o + 4);
}

// L16 packets (big-endian, 352 frames) from s16le bytes.
function pcmPackets(s16le) {
    const packets = [];
    for (let o = 0; o < s16le.length; o += 352 * 4) {
        const chunk = s16le.subarray(o, o + 352 * 4);
        const be = Buffer.alloc(chunk.length);
        for (let i = 0; i < chunk.length; i += 2) be.writeInt16BE(chunk.readInt16LE(i), i);
        packets.push({ data: be, frames: chunk.length / 4 });
    }
    return packets;
}

// opts: { port, codec: 'pcm'|'alac', packets: [{ data, frames }], fmtp, encrypt }. fmtp is
// the ALAC setup after the payload type, as in "4096 0 16 40 10 14 2 255 0 0 44100".
function send(opts) {
    const { port, codec, packets, encrypt } = opts;
    const airportPub = crypto.createPublicKey(AIRPORT_PUB);
    const aesKey = crypto.randomBytes(16);
    const aesIv = crypto.randomBytes(16);
    const seal = data => {
        if (!encrypt) return data;
        const n = data.length & ~15;
        const c = crypto.createCipheriv('aes-128-cbc', aesKey, aesIv);
        c.setAutoPadding(false);
        return Buffer.concat([c.update(data.subarray(0, n)), c.final(), data.subarray(n)]);
    };
    const b64 = b => b.toString('base64').replace(/=+$/, '');
    const sdp = ['v=0', 'o=iTunes 1 0 IN IP4 127.0.0.1', 's=iTunes', 'c=IN IP4 127.0.0.1', 't=0 0', 'm=audio 0 RTP/AVP 96',
        codec === 'alac' ? 'a=rtpmap:96 AppleLossless' : 'a=rtpmap:96 L16/44100/2',
        ...(codec === 'alac' ? [`a=fmtp:96 ${opts.fmtp || '352 0 16 40 10 14 2 255 0 0 44100'}`] : []),
        ...(encrypt ? [
            `a=rsaaeskey:${b64(crypto.publicEncrypt({ key: airportPub, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, aesKey))}`,
            `a=aesiv:${b64(aesIv)}`,
        ] : []),
        ''].join('\r\n');

    const control = dgram.createSocket('udp4');
    const timing = dgram.createSocket('udp4');
    const audio = dgram.createSocket('udp4');
    const sent = new Map();
    const stats = { errors: [], largest: 0 };
    for (const s of [control, timing, audio]) s.on('error', err => stats.errors.push(err.message));
    timing.on('message', (m, r) => {
        if ((m[1] & 0x7f) !== 0x52) return;
        const t = ntpNow();
        const rep = Buffer.alloc(32);
        rep[0] = 0x80; rep[1] = 0xd3; rep.writeUInt16BE(7, 2);
        m.copy(rep, 8, 24, 32);
        writeNtp(rep, 16, t);
        writeNtp(rep, 24, ntpNow());
        timing.send(rep, r.port, r.address);
    });
    control.on('message', (m, r) => {
        if ((m[1] & 0x7f) !== 0x55) return;
        const first = m.readUInt16BE(4);
        const n = m.readUInt16BE(6);
        for (let i = 0; i < n; i++) {
            const p = sent.get((first + i) & 0xffff);
            if (p) control.send(Buffer.concat([Buffer.from([0x80, 0xd6, 0, 1]), p]), r.port, r.address);
        }
    });

    let cseq = 0;
    let pending = null;
    let buf = Buffer.alloc(0);
    let sock;
    const rtsp = (method, headers = {}, body = '') => new Promise(resolve => {
        const b = Buffer.from(body);
        let req = `${method} ${method === 'OPTIONS' ? '*' : 'rtsp://127.0.0.1/1'} RTSP/1.0\r\nCSeq: ${++cseq}\r\nUser-Agent: AirPlay/381.13\r\nX-Apple-Client-Name: Test\r\n`;
        for (const k of Object.keys(headers)) req += `${k}: ${headers[k]}\r\n`;
        if (b.length) req += `Content-Length: ${b.length}\r\n`;
        pending = resolve;
        sock.write(Buffer.concat([Buffer.from(req + '\r\n'), b]));
    });
    const onData = d => {
        buf = Buffer.concat([buf, d]);
        const e = buf.indexOf('\r\n\r\n');
        if (e < 0) return;
        const head = buf.toString('utf8', 0, e);
        const len = +((head.match(/Content-Length: (\d+)/i) || [])[1] || 0);
        if (buf.length < e + 4 + len) return;
        buf = buf.subarray(e + 4 + len);
        const p = pending;
        pending = null;
        if (p) p(head);
    };
    const bind = s => new Promise(r => s.bind(0, '127.0.0.1', r));
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const ok = (head, what) => { if (!/^RTSP\/1.0 200/.test(head)) throw new Error(`${what}: ${head.split('\r\n')[0]}`); };

    return (async () => {
        await bind(control);
        await bind(timing);
        await bind(audio);
        sock = net.connect(port, '127.0.0.1');
        sock.on('data', onData);
        await new Promise((resolve, reject) => { sock.on('connect', resolve); sock.on('error', reject); });
        const challenge = crypto.randomBytes(16);
        let head = await rtsp('OPTIONS', { 'Apple-Challenge': b64(challenge) });
        ok(head, 'OPTIONS');
        const resp = (head.match(/Apple-Response: (.*)/) || [])[1];
        const plain = crypto.publicDecrypt({ key: airportPub, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(resp.trim(), 'base64'));
        if (!plain.subarray(0, 16).equals(challenge)) throw new Error('Apple-Response does not verify');
        ok(await rtsp('ANNOUNCE', { 'Content-Type': 'application/sdp' }, sdp), 'ANNOUNCE');
        head = await rtsp('SETUP', { Transport: `RTP/AVP/UDP;unicast;interleaved=0-1;mode=record;control_port=${control.address().port};timing_port=${timing.address().port}` });
        ok(head, 'SETUP');
        const server = { audio: +head.match(/server_port=(\d+)/)[1], control: +head.match(/control_port=(\d+)/)[1] };
        const seq0 = 1000 + Math.floor(Math.random() * 60000);
        const rtp0 = Math.floor(Math.random() * 4e9);
        ok(await rtsp('RECORD', { Range: 'npt=0-', 'RTP-Info': `seq=${seq0};rtptime=${rtp0}` }), 'RECORD');

        // Real time: frame rtp plays LATENCY after it is due.
        const base = performance.now();
        let seq = seq0;
        let rtp = rtp0;
        let lastSync = -1e9;
        let first = true;
        for (const p of packets) {
            while (rtp > rtp0 + (performance.now() - base) * 44.1) await sleep(4);
            if (performance.now() - lastSync > 1000) {
                const t = performance.now();
                const rtpNow = rtp0 + Math.round((t - base) * 44.1);
                const s = Buffer.alloc(20);
                s[0] = first ? 0x90 : 0x80; s[1] = 0xd4; s.writeUInt16BE(7, 2);
                s.writeUInt32BE((rtpNow - LATENCY) >>> 0, 4);
                writeNtp(s, 8, t + NTP_BASE);
                s.writeUInt32BE(rtpNow >>> 0, 16);
                control.send(s, server.control, '127.0.0.1');
                lastSync = t;
            }
            const hdr = Buffer.alloc(12);
            hdr[0] = 0x80; hdr[1] = first ? 0xe0 : 0x60;
            hdr.writeUInt16BE(seq & 0xffff, 2);
            hdr.writeUInt32BE(rtp >>> 0, 4);
            hdr.writeUInt32BE(0x1234, 8);
            const pkt = Buffer.concat([hdr, seal(p.data)]);
            stats.largest = Math.max(stats.largest, pkt.length);
            sent.set(seq & 0xffff, pkt);
            audio.send(pkt, server.audio, '127.0.0.1');
            first = false;
            seq++;
            rtp += p.frames;
        }
        await sleep(LATENCY / 44.1 + 1500); // let the last packets play out
        await rtsp('TEARDOWN');
        sock.destroy();
        control.close();
        timing.close();
        audio.close();
        return stats;
    })();
}

module.exports = { send, pcmPackets };
