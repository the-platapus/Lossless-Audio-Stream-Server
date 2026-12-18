'use strict';
// AirPlay input: the server shows up as an AirPlay speaker (the original AirPlay, "RAOP",
// the protocol of the AirPort Express), so iPhones, iPads, Macs and iTunes can play to it.
// Audio arrives as ALAC over RTP. It's decoded, timed against the sender's clock and handed
// out as a steady 44.1 kHz PCM stream, which the server sends to its listeners like any
// other input. Hand-written, so it needs no npm packages.

const net = require('net');
const dgram = require('dgram');
const crypto = require('crypto');
const os = require('os');
const { EventEmitter } = require('events');
const { performance } = require('perf_hooks');
const { AlacDecoder } = require('./alac');
const PCM = require('./pcm');
const { encodeName, readName } = require('./cast-protocol');

const RATE = 44100;
const CHANNELS = 2;
const TICK_MS = 10;
const JUMP_MS = 30;                 // realign when the audio is this far from where it should be
const RESEND_ROOM_MS = 250;         // time kept for asking the sender to resend a lost packet
const MAX_QUEUE_MS = 10000;
const STALL_MS = 2000;              // no packets for this long: the sender has stopped
const RESEND_RETRY_MS = 150;
const RESEND_TRIES = 3;
const TIMING_FAST_MS = 300;
const TIMING_MS = 3000;
const OFFSET_WINDOW = 12;
const ANCHORS = 8;
const DEFAULT_LATENCY_FRAMES = 88200; // 2 s, until the sender's first sync packet says otherwise
const VOLUME_RANGE_DB = 60;         // AirPlay's -30..0 dB slider spread over 60 dB
const DEFAULT_PORT = 6161;
const DEFAULT_NAME = 'Lossless Audio Stream';
const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const SERVICE = '_raop._tcp.local';

// The AirPort Express private key, public since 2011 and shipped by every open-source
// AirPlay receiver (this copy is shairport-sync's). Senders encrypt the session key to it
// and check that the receiver can sign their challenge with it.
const AIRPORT_KEY = crypto.createPrivateKey([
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEpQIBAAKCAQEA59dE8qLieItsH1WgjrcFRKj6eUWqi+bGLOX1HL3U3GhC/j0Qg90u3sG/1CUt',
    'wC5vOYvfDmFI6oSFXi5ELabWJmT2dKHzBJKa3k9ok+8t9ucRqMd6DZHJ2YCCLlDRKSKv6kDqnw4U',
    'wPdpOMXziC/AMj3Z/lUVX1G7WSHCAWKf1zNS1eLvqr+boEjXuBOitnZ/bDzPHrTOZz0Dew0uowxf',
    '/+sG+NCK3eQJVxqcaJ/vEHKIVd2M+5qL71yJQ+87X6oV3eaYvt3zWZYD6z5vYTcrtij2VZ9Zmni/',
    'UAaHqn9JdsBWLUEpVviYnhimNVvYFZeCXg/IdTQ+x4IRdiXNv5hEewIDAQABAoIBAQDl8Axy9XfW',
    'BLmkzkEiqoSwF0PsmVrPzH9KsnwLGH+QZlvjWd8SWYGN7u1507HvhF5N3drJoVU3O14nDY4TFQAa',
    'LlJ9VM35AApXaLyY1ERrN7u9ALKd2LUwYhM7Km539O4yUFYikE2nIPscEsA5ltpxOgUGCY7b7ez5',
    'NtD6nL1ZKauw7aNXmVAvmJTcuPxWmoktF3gDJKK2wxZuNGcJE0uFQEG4Z3BrWP7yoNuSK3dii2jm',
    'lpPHr0O/KnPQtzI3eguhe0TwUem/eYSdyzMyVx/YpwkzwtYL3sR5k0o9rKQLtvLzfAqdBxBurciz',
    'aaA/L0HIgAmOit1GJA2saMxTVPNhAoGBAPfgv1oeZxgxmotiCcMXFEQEWflzhWYTsXrhUIuz5jFu',
    'a39GLS99ZEErhLdrwj8rDDViRVJ5skOp9zFvlYAHs0xh92ji1E7V/ysnKBfsMrPkk5KSKPrnjndM',
    'oPdevWnVkgJ5jxFuNgxkOLMuG9i53B4yMvDTCRiIPMQ++N2iLDaRAoGBAO9v//mU8eVkQaoANf0Z',
    'oMjW8CN4xwWA2cSEIHkd9AfFkftuv8oyLDCG3ZAf0vrhrrtkrfa7ef+AUb69DNggq4mHQAYBp7L+',
    'k5DKzJrKuO0r+R0YbY9pZD1+/g9dVt91d6LQNepUE/yY2PP5CNoFmjedpLHMOPFdVgqDzDFxU8hL',
    'AoGBANDrr7xAJbqBjHVwIzQ4To9pb4BNeqDndk5Qe7fT3+/H1njGaC0/rXE0Qb7q5ySgnsCb3DvA',
    'cJyRM9SJ7OKlGt0FMSdJD5KG0XPIpAVNwgpXXH5MDJg09KHeh0kXo+QA6viFBi21y340NonnEfdf',
    '54PX4ZGS/Xac1UK+pLkBB+zRAoGAf0AY3H3qKS2lMEI4bzEFoHeK3G895pDaK3TFBVmD7fV0Zhov',
    '17fegFPMwOII8MisYm9ZfT2Z0s5Ro3s5rkt+nvLAdfC/PYPKzTLalpGSwomSNYJcB9HNMlmhkGzc',
    '1JnLYT4iyUyx6pcZBmCd8bD0iwY/FzcgNDaUmbX9+XDvRA0CgYEAkE7pIPlE71qvfJQgoA9em0gI',
    'LAuE4Pu13aKiJnfft7hIjbK+5kyb3TysZvoyDnb3HOKvInK7vXbKuU4ISgxB2bB3HcYzQMGsz1qJ',
    '2gG0N5hvJpzwwhbhXqFKA4zaaSrw622wDniAK5MlIE0tIAKKP4yxNGjoD2QYjhBGuhvkWKY=',
    '-----END RSA PRIVATE KEY-----',
].join('\n'));

const now = () => performance.now();
const NTP_BASE_MS = performance.timeOrigin + 2208988800000; // performance.now() -> NTP ms

function readNtp(buf, off) {
    return buf.readUInt32BE(off) * 1000 + buf.readUInt32BE(off + 4) / 4294967296 * 1000;
}

function writeNtp(buf, off, ntpMs) {
    const s = Math.floor(ntpMs / 1000);
    buf.writeUInt32BE(s >>> 0, off);
    buf.writeUInt32BE(Math.floor((ntpMs / 1000 - s) * 4294967296) >>> 0, off + 4);
}

function airplaySettings(config) {
    const a = config.airplay || {};
    const port = Number.isInteger(a.port) && a.port > 0 && a.port < 65536 ? a.port : DEFAULT_PORT;
    return {
        enabled: a.enabled !== false,
        name: typeof a.name === 'string' && a.name.trim() ? a.name.trim().slice(0, 50) : DEFAULT_NAME,
        port,
        volume: a.volume !== false,
    };
}

// Real network interfaces only: no loopback, Docker, VPN or VM bridges.
function lanInterfaces() {
    const out = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
        if (/^(lo|docker|br-|veth|virbr|vmnet|vboxnet|tailscale|zt|tun|tap|wg|utun|vEthernet)/i.test(name)) continue;
        for (const a of list || []) {
            if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address, netmask: a.netmask, mac: a.mac });
        }
    }
    return out;
}

const ipNum = ip => ip.split('.').reduce((n, p) => n * 256 + (+p), 0);
const sameSubnet = (a, b, mask) => ((ipNum(a) & ipNum(mask)) >>> 0) === ((ipNum(b) & ipNum(mask)) >>> 0);

function ipBytes(ip) {
    const v4 = ip.replace(/^::ffff:/i, '');
    if (net.isIPv4(v4)) return Buffer.from(v4.split('.').map(Number));
    const [head, tail] = ip.split('::');
    const h = head ? head.split(':') : [];
    const t = tail !== undefined && tail ? tail.split(':') : [];
    const groups = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
    const out = Buffer.alloc(16);
    groups.forEach((g, i) => out.writeUInt16BE(parseInt(g, 16) || 0, i * 2));
    return out;
}

// DMAP metadata from iTunes / iOS: title, artist and album.
function parseDmap(buf, out = {}) {
    for (let i = 0; i + 8 <= buf.length;) {
        const code = buf.toString('latin1', i, i + 4);
        const len = buf.readUInt32BE(i + 4);
        const data = buf.subarray(i + 8, i + 8 + len);
        if (code === 'mlit') parseDmap(data, out);
        else if (code === 'minm') out.title = data.toString('utf8');
        else if (code === 'asar') out.artist = data.toString('utf8');
        else if (code === 'asal') out.album = data.toString('utf8');
        i += 8 + len;
    }
    return out;
}

// ------------------------------------------------------------------ mDNS advertising

function rr(name, type, cacheFlush, ttl, rdata) {
    const head = Buffer.alloc(10);
    head.writeUInt16BE(type, 0);
    head.writeUInt16BE(cacheFlush ? 0x8001 : 1, 2);
    head.writeUInt32BE(ttl, 4);
    head.writeUInt16BE(rdata.length, 8);
    return Buffer.concat([encodeName(name), head, rdata]);
}

function txtData(pairs) {
    return Buffer.concat(pairs.map(p => {
        const b = Buffer.from(p, 'utf8');
        return Buffer.concat([Buffer.from([b.length]), b]);
    }));
}

// Answers mDNS questions for one service so senders can find it. Shares UDP 5353 with
// the system's own responder (Avahi, Bonjour, Windows), which all allow that.
class MdnsAdvertiser {
    constructor({ instance, host, port, txt, log }) {
        this.instance = `${instance}.${SERVICE}`;
        this.host = host;
        this.port = port;
        this.txt = txt;
        this.log = log;
        this.sock = null;
        this.timers = [];
    }

    start() {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        this.sock = sock;
        sock.on('error', err => {
            this.log(`❗ AirPlay can't advertise itself on the network (UDP 5353): ${err.message}`);
            this.stop();
        });
        sock.on('message', (msg, rinfo) => {
            try { this.onQuery(msg, rinfo); } catch (e) { /* malformed packet from someone else */ }
        });
        sock.bind(MDNS_PORT, () => {
            try { sock.setMulticastTTL(255); } catch (e) { /* ignore */ }
            for (const ifc of lanInterfaces()) {
                try { sock.addMembership(MDNS_ADDR, ifc.address); } catch (e) { /* already joined */ }
            }
            // Announce a few times so browsers that are already looking see it at once.
            [0, 1000, 3000].forEach(ms => this.timers.push(setTimeout(() => this.announce(120), ms)));
        });
    }

    stop() {
        this.timers.forEach(clearTimeout);
        this.timers = [];
        if (!this.sock) return;
        const sock = this.sock;
        this.sock = null;
        try { sock.close(); } catch (e) { /* already closed */ }
    }

    records(address, ttl) {
        const srv = Buffer.alloc(6);
        srv.writeUInt16BE(0, 0);
        srv.writeUInt16BE(0, 2);
        srv.writeUInt16BE(this.port, 4);
        return {
            ptr: rr(SERVICE, 12, false, ttl ? 4500 : 0, encodeName(this.instance)),
            srv: rr(this.instance, 33, true, ttl, Buffer.concat([srv, encodeName(this.host)])),
            txt: rr(this.instance, 16, true, ttl ? 4500 : 0, txtData(this.txt)),
            a: rr(this.host, 1, true, ttl, Buffer.from(address.split('.').map(Number))),
            meta: rr('_services._dns-sd._udp.local', 12, false, ttl ? 4500 : 0, encodeName(SERVICE)),
        };
    }

    packet(id, questions, answers, additional) {
        const head = Buffer.alloc(12);
        head.writeUInt16BE(id, 0);
        head.writeUInt16BE(0x8400, 2); // response, authoritative
        head.writeUInt16BE(questions.length, 4);
        head.writeUInt16BE(answers.length, 6);
        head.writeUInt16BE(additional.length, 10);
        return Buffer.concat([head, ...questions, ...answers, ...additional]);
    }

    // One multicast send per interface, each carrying that interface's address. Sends are
    // chained because the outgoing interface is a socket-wide setting.
    multicastEach(build) {
        const list = lanInterfaces();
        const next = i => {
            if (i >= list.length || !this.sock) return;
            try {
                this.sock.setMulticastInterface(list[i].address);
                this.sock.send(build(list[i].address), MDNS_PORT, MDNS_ADDR, () => next(i + 1));
            } catch (e) {
                next(i + 1);
            }
        };
        next(0);
    }

    announce(ttl) {
        this.multicastEach(addr => {
            const r = this.records(addr, ttl);
            return this.packet(0, [], [r.ptr, r.srv, r.txt, r.a], []);
        });
    }

    onQuery(msg, rinfo) {
        if (!this.sock || msg.length < 12) return;
        const flags = msg.readUInt16BE(2);
        if (flags & 0x8000) return; // a response, not a question
        const qd = msg.readUInt16BE(4);
        let off = 12;
        const want = new Set();
        let unicast = rinfo.port !== MDNS_PORT;
        const questions = [];
        for (let i = 0; i < qd; i++) {
            let name;
            [name, off] = readName(msg, off);
            const type = msg.readUInt16BE(off);
            const qclass = msg.readUInt16BE(off + 2);
            off += 4;
            if (qclass & 0x8000) unicast = true;
            questions.push(Buffer.concat([encodeName(name), msg.subarray(off - 4, off)]));
            const n = name.toLowerCase();
            const any = type === 255;
            if (n === SERVICE.toLowerCase() && (type === 12 || any)) want.add('ptr');
            if (n === this.instance.toLowerCase() && (type === 33 || any)) want.add('srv');
            if (n === this.instance.toLowerCase() && (type === 16 || any)) want.add('txt');
            if (n === this.host.toLowerCase() && (type === 1 || any)) want.add('a');
            if (n === '_services._dns-sd._udp.local' && (type === 12 || any)) want.add('meta');
        }
        if (!want.size) return;
        const ifc = lanInterfaces().find(i => sameSubnet(i.address, rinfo.address, i.netmask)) || lanInterfaces()[0];
        if (!ifc) return;
        const r = this.records(ifc.address, 120);
        const answers = [];
        const additional = [];
        if (want.has('meta')) answers.push(r.meta);
        if (want.has('ptr')) { answers.push(r.ptr); additional.push(r.srv, r.txt, r.a); }
        if (want.has('srv')) answers.push(r.srv);
        if (want.has('txt')) answers.push(r.txt);
        if (want.has('a')) answers.push(r.a);
        if ((want.has('srv') || want.has('txt')) && !want.has('ptr') && !want.has('a')) additional.push(r.a);
        // Legacy (non-5353) queriers need the ID and question echoed back.
        const legacy = rinfo.port !== MDNS_PORT;
        const pkt = this.packet(legacy ? msg.readUInt16BE(0) : 0, legacy ? questions : [], answers, additional);
        if (unicast) {
            this.sock.send(pkt, rinfo.port, rinfo.address, () => {});
        } else {
            try { this.sock.setMulticastInterface(ifc.address); } catch (e) { /* ignore */ }
            this.sock.send(pkt, MDNS_PORT, MDNS_ADDR, () => {});
        }
    }
}

// ------------------------------------------------------------------ clock offset

// Tracks (sender clock - local clock) from timing exchanges, NTP style: the lowest-delay
// recent reply wins, projected forward along the measured drift.
class OffsetTracker {
    constructor() {
        this.samples = [];
        this.drift = 0;
    }

    add(t, offset, rtt) {
        this.samples.push({ t, offset, rtt });
        if (this.samples.length > OFFSET_WINDOW) this.samples.shift();
        const best = this.best();
        const good = this.samples.filter(s => s.rtt <= best.rtt + 2);
        if (good.length >= 3 && good[good.length - 1].t - good[0].t > 15000) {
            const mt = good.reduce((a, s) => a + s.t, 0) / good.length;
            const mo = good.reduce((a, s) => a + s.offset, 0) / good.length;
            let num = 0, den = 0;
            for (const s of good) {
                num += (s.t - mt) * (s.offset - mo);
                den += (s.t - mt) * (s.t - mt);
            }
            this.drift = den ? Math.max(-5e-4, Math.min(5e-4, num / den)) : 0;
        }
    }

    best() {
        const t = now();
        let best = null;
        for (const s of this.samples) {
            const score = s.rtt + (t - s.t) * 1e-4;
            if (!best || score < best.score) best = { ...s, score };
        }
        return best;
    }

    at(t) {
        const b = this.best();
        return b ? b.offset + this.drift * (t - b.t) : null;
    }
}

// ------------------------------------------------------------------ one sender's session

class Session {
    constructor(receiver, socket) {
        this.rx = receiver;
        this.socket = socket;
        this.remote = (socket.remoteAddress || '').replace(/^::ffff:/i, '');
        this.sender = this.remote;
        this.codec = null;
        this.decoder = null;
        this.aesKey = null;
        this.aesIv = null;
        this.controlPort = 0;
        this.timingPort = 0;
        this.audioFrom = null;
        this.decodeFailed = false;
        this.recording = false;
        this.queue = [];            // decoded packets sorted by rtp: { rtp, frames, pcm }
        this.cursor = null;         // next rtp frame to play, or null when not playing
        this.aligned = false;
        this.flushBefore = null;
        this.lastPacketAt = 0;
        this.rtpLast = null;
        this.rtpExt = 0;
        this.seqLast = null;
        this.seqExt = 0;
        this.nextSeq = null;
        this.missing = new Map();   // ext seq -> { at, tries }
        this.anchors = [];          // recent sync points: { rtp, ntp } (sender clock)
        this.latencyFrames = DEFAULT_LATENCY_FRAMES;
        this.extraMs = 0;
        this.lead = 1000;
        this.timing = new OffsetTracker();
        this.syncOffset = [];       // (sender clock - arrival) from sync packets, as a fallback
        this.timingTimer = null;
        this.timingSent = 0;
        this.meta = {};
        this.volumeDb = 0;
        this.firstPacket = null;
    }

    unwrapRtp(r) {
        if (this.rtpLast === null) {
            this.rtpExt = r;
        } else {
            this.rtpExt += (r - this.rtpLast) | 0;
        }
        this.rtpLast = r;
        return this.rtpExt;
    }

    unwrapSeq(s) {
        if (this.seqLast === null) {
            this.seqExt = s;
        } else {
            this.seqExt += ((s - this.seqLast) << 16) >> 16;
        }
        this.seqLast = s;
        return this.seqExt;
    }

    startTiming() {
        if (this.timingTimer) return;
        const tick = () => {
            this.sendTimingRequest();
            this.timingTimer = setTimeout(tick, this.timingSent < 5 ? TIMING_FAST_MS : TIMING_MS);
        };
        tick();
    }

    stop() {
        clearTimeout(this.timingTimer);
        this.timingTimer = null;
    }

    sendTimingRequest() {
        if (!this.timingPort) return;
        const pkt = Buffer.alloc(32);
        pkt[0] = 0x80;
        pkt[1] = 0xd2;
        pkt.writeUInt16BE(7, 2);
        writeNtp(pkt, 24, now() + NTP_BASE_MS);
        this.timingSent++;
        this.rx.timingSock.send(pkt, this.timingPort, this.remote, () => {});
    }

    onTiming(msg, rinfo) {
        const t = now();
        if (msg.length < 32) return;
        const type = msg[1] & 0x7f;
        if (type === 0x52) { // their request: answer it
            const reply = Buffer.alloc(32);
            reply[0] = 0x80;
            reply[1] = 0xd3;
            reply.writeUInt16BE(7, 2);
            msg.copy(reply, 8, 24, 32);         // origin = their transmit time
            writeNtp(reply, 16, t + NTP_BASE_MS);
            writeNtp(reply, 24, now() + NTP_BASE_MS);
            this.rx.timingSock.send(reply, rinfo.port, rinfo.address, () => {});
        } else if (type === 0x53) { // reply to ours
            const t1 = readNtp(msg, 8), t2 = readNtp(msg, 16), t3 = readNtp(msg, 24);
            const t4 = t + NTP_BASE_MS;
            const rtt = (t4 - t1) - (t3 - t2);
            if (rtt < 0 || rtt > 1000) return;
            this.timing.add(t, ((t2 - t1) + (t3 - t4)) / 2, rtt);
        }
    }

    // Sender clock minus local clock, in ms.
    offsetAt(t) {
        const o = this.timing.at(t);
        if (o !== null) return o;
        // No timing replies: sync packets carry the sender's "now", which arrives a little
        // late, so the largest recent value is the best guess.
        if (!this.syncOffset.length) return null;
        return Math.max(...this.syncOffset);
    }

    onControl(msg) {
        if (msg.length < 4) return;
        const type = msg[1] & 0x7f;
        if (type === 0x54 && msg.length >= 20) { // sync: frame (now - latency) plays at NTP time
            const t = now();
            const rtpLess = this.unwrapRtpPeek(msg.readUInt32BE(4));
            const ntp = readNtp(msg, 8);
            const rtpNow = this.unwrapRtpPeek(msg.readUInt32BE(16));
            const latency = rtpNow - rtpLess;
            if (latency > 0 && latency < RATE * 10) this.latencyFrames = latency;
            this.anchors.push({ rtp: rtpLess, ntp });
            if (this.anchors.length > ANCHORS) this.anchors.shift();
            this.syncOffset.push(ntp - (t + NTP_BASE_MS));
            if (this.syncOffset.length > 8) this.syncOffset.shift();
        } else if (type === 0x56 && msg.length > 16) { // a packet we asked to have resent
            this.onAudio(msg.subarray(4), true);
        }
    }

    // Unwrap an rtp timestamp from a control packet without moving the audio reference.
    unwrapRtpPeek(r) {
        if (this.rtpLast === null) return r;
        return this.rtpExt + ((r - this.rtpLast) | 0);
    }

    onAudio(pkt, resent) {
        if (pkt.length < 12 || !this.codec) return;
        const t = now();
        const seq = this.unwrapSeq(pkt.readUInt16BE(2));
        const rtp = this.unwrapRtp(pkt.readUInt32BE(4));
        if (this.flushBefore !== null && rtp < this.flushBefore) return;
        this.lastPacketAt = t;
        if (!this.firstPacket) this.firstPacket = { rtp, at: t };

        this.missing.delete(seq);
        if (!resent) {
            if (this.nextSeq !== null && seq > this.nextSeq && seq - this.nextSeq < 1000) {
                this.requestResend(this.nextSeq, seq - this.nextSeq);
                for (let s = this.nextSeq; s < seq; s++) this.missing.set(s, { at: t, tries: 1 });
            }
            if (this.nextSeq === null || seq >= this.nextSeq) this.nextSeq = seq + 1;
        }

        let payload = pkt.subarray(12);
        if (this.aesKey) {
            const n = payload.length & ~15;
            const d = crypto.createDecipheriv('aes-128-cbc', this.aesKey, this.aesIv);
            d.setAutoPadding(false);
            payload = Buffer.concat([d.update(payload.subarray(0, n)), d.final(), payload.subarray(n)]);
        }
        let pcm;
        try {
            if (this.codec === 'alac') {
                pcm = this.decoder.decode(payload);
            } else {
                const frames = payload.length >> 2;
                pcm = new Int16Array(frames * 2);
                for (let i = 0; i < frames * 2; i++) pcm[i] = payload.readInt16BE(i * 2);
            }
        } catch (err) {
            this.rx.warnOnce(`❗ AirPlay: couldn't decode audio from ${this.sender}: ${err.message}`);
            if (!this.decodeFailed) {
                this.decodeFailed = true;
                this.rx.emit('streamError');
            }
            return;
        }
        const frames = pcm.length >> 1;
        if (!frames) return;
        if (this.cursor !== null && rtp + frames <= this.cursor) return; // too late to use

        const q = this.queue;
        let i = q.length;
        while (i > 0 && q[i - 1].rtp > rtp) i--;
        if (i > 0 && q[i - 1].rtp === rtp) return; // duplicate
        q.splice(i, 0, { rtp, frames, pcm });
        const maxFrames = MAX_QUEUE_MS * RATE / 1000;
        while (q.length && q[q.length - 1].rtp - q[0].rtp > maxFrames) q.shift();
    }

    requestResend(fromSeq, count) {
        if (!this.controlPort) return;
        const pkt = Buffer.alloc(8);
        pkt[0] = 0x80;
        pkt[1] = 0xd5;
        pkt.writeUInt16BE(1, 2);
        pkt.writeUInt16BE(fromSeq & 0xffff, 4);
        pkt.writeUInt16BE(Math.min(count, 0xffff), 6);
        this.rx.controlSock.send(pkt, this.controlPort, this.remote, () => {});
    }

    retryResends(t) {
        for (const [seq, m] of this.missing) {
            if (t - m.at > 2000 || m.tries >= RESEND_TRIES) {
                this.missing.delete(seq);
            } else if (t - m.at > RESEND_RETRY_MS * m.tries) {
                m.tries++;
                this.requestResend(seq, 1);
            }
        }
    }

    // Local time (performance.now) at which frame rtp should come out of the speakers,
    // or null while the sender's timing is still unknown.
    playTime(rtp) {
        if (!this.anchors.length) {
            // No sync packet yet: assume the usual 2 s latency from when audio began.
            if (!this.firstPacket || now() - this.firstPacket.at < 1000) return null;
            return this.firstPacket.at + (rtp - this.firstPacket.rtp + this.latencyFrames) * 1000 / RATE + this.extraMs;
        }
        const offset = this.offsetAt(now());
        if (offset === null) return null;
        // Senders stamp sync packets a few ms unevenly; the median of the recent ones,
        // each projected to this frame, is far steadier than the latest alone.
        const proj = this.anchors.map(a => a.ntp + (rtp - a.rtp) * 1000 / RATE).sort((a, b) => a - b);
        const mid = proj.length >> 1;
        const ntp = proj.length & 1 ? proj[mid] : (proj[mid - 1] + proj[mid]) / 2;
        return ntp - offset - NTP_BASE_MS + this.extraMs;
    }

    flush(rtp32) {
        const rtp = rtp32 === null ? null : this.unwrapRtpPeek(rtp32);
        this.flushBefore = rtp;
        this.queue = rtp === null ? [] : this.queue.filter(p => p.rtp >= rtp);
        this.cursor = null;
        this.missing.clear();
        this.firstPacket = null;
        this.anchors = []; // wait for the sender's fresh sync packet before playing again
    }

    // Start playing from the oldest queued packet, if the sender's clock is known.
    maybeStart(lead) {
        if (!this.queue.length) return false;
        // Lead is how long the server sends audio ahead of playing it; if the sender's own
        // latency doesn't cover that plus room for resends, play later than it asked.
        this.extraMs = Math.max(0, lead + RESEND_ROOM_MS - this.latencyFrames * 1000 / RATE);
        if (this.playTime(this.queue[0].rtp) === null) return false;
        this.lead = lead;
        this.cursor = this.queue[0].rtp;
        this.aligned = false;
        return true;
    }

    // Copy n frames starting at the cursor into out (silence for holes) and advance.
    take(out, outOff, n) {
        const q = this.queue;
        let c = this.cursor;
        let left = n;
        let o = outOff;
        while (left > 0) {
            while (q.length && q[0].rtp + q[0].frames <= c) q.shift();
            const p = q[0];
            if (!p) {
                out.fill(0, o * 2, (o + left) * 2);
                c += left;
                break;
            }
            if (p.rtp > c) {
                const k = Math.min(left, p.rtp - c);
                out.fill(0, o * 2, (o + k) * 2);
                c += k; o += k; left -= k;
                continue;
            }
            const from = c - p.rtp;
            const k = Math.min(left, p.frames - from);
            out.set(p.pcm.subarray(from * 2, (from + k) * 2), o * 2);
            c += k; o += k; left -= k;
        }
        this.cursor = c;
    }

    skipTo(rtp) {
        this.cursor = rtp;
        while (this.queue.length && this.queue[0].rtp + this.queue[0].frames <= rtp) this.queue.shift();
    }
}

// ------------------------------------------------------------------ receiver

class AirPlayReceiver extends EventEmitter {
    constructor({ loadConfig, log, leadMs, advertise }) {
        super();
        this.loadConfig = loadConfig;
        this.log = log;
        this.leadMs = leadMs || (() => 1000);
        this.advertise = advertise !== false; // tests turn off mDNS so no test speaker shows up on the LAN
        this.settings = airplaySettings(loadConfig());
        this.session = null;
        this.sinks = new Set();
        this.outClock = null;
        this.gain = 1;
        this.scratch = new Int16Array(RATE * 2 * 2);
        this.warned = new Set();
        this.mdns = null;
        this.server = null;
        this.ticker = null;
        this.wasPlaying = false;
        this.stale = new Set();     // ip:port of senders just replaced, still sending for a moment
        this.lastGain = 1;          // the last sender's volume, for the chime after it leaves
        this.lastEndError = false;  // whether the last sender left by error
    }

    get enabled() {
        return this.settings.enabled && !!this.server;
    }

    // True while a sender is connected; the server then plays AirPlay instead of its input.
    get active() {
        return !!this.session;
    }

    warnOnce(msg) {
        if (this.warned.has(msg)) return;
        this.warned.add(msg);
        this.log(msg);
    }

    start() {
        if (!this.settings.enabled) return;
        const { port, name } = this.settings;
        const ifc = lanInterfaces()[0];
        const macHex = ifc && ifc.mac && ifc.mac !== '00:00:00:00:00:00'
            ? ifc.mac.replace(/:/g, '').toUpperCase()
            : crypto.createHash('sha1').update(os.hostname()).digest('hex').slice(0, 12).toUpperCase();
        this.mac = Buffer.from(macHex, 'hex');

        this.audioSock = this.udp((s, msg, rinfo) => {
            if (s.audioFrom === null) s.audioFrom = rinfo.port;
            s.onAudio(msg, false);
        });
        this.controlSock = this.udp((s, msg) => s.onControl(msg));
        this.timingSock = this.udp((s, msg, rinfo) => s.onTiming(msg, rinfo));

        const server = net.createServer(socket => this.onConnection(socket));
        server.on('error', err => {
            this.log(`❗ AirPlay is off: couldn't listen on port ${port} (${err.message}). Set airplay.port in config.json to another port.`);
            this.server = null;
            if (this.mdns) this.mdns.stop();
        });
        server.listen(port, () => {
            this.server = server;
            const txt = [
                'txtvers=1', 'ch=2', 'cn=0,1', 'et=0,1', 'sv=false', 'da=true',
                'sr=44100', 'ss=16', 'pw=false', 'vn=65537', 'tp=UDP', 'md=0', 'vs=105.1',
                'am=LosslessAudioStream', 'sm=false', 'ek=1',
            ];
            if (this.advertise) {
                this.mdns = new MdnsAdvertiser({
                    instance: `${macHex}@${name}`,
                    host: `LASS-${macHex}.local`,
                    port, txt, log: this.log,
                });
                this.mdns.start();
            }
            this.log(`📲 AirPlay speaker "${name}" is ready on port ${port}.`);
        });
        this.ticker = setInterval(() => this.tick(), TICK_MS);
    }

    udp(onMessage) {
        const sock = dgram.createSocket('udp4');
        sock.on('message', (msg, rinfo) => {
            const s = this.session;
            const ip = rinfo.address.replace(/^::ffff:/i, '');
            if (!s || ip !== s.remote || this.stale.has(`${ip}:${rinfo.port}`)) return;
            try { onMessage(s, msg, rinfo); } catch (err) { this.warnOnce(`❗ AirPlay packet error: ${err.message}`); }
        });
        sock.on('error', err => this.log(`❗ AirPlay UDP error: ${err.message}`));
        sock.bind(0);
        return sock;
    }

    // ---- RTSP

    onConnection(socket) {
        socket.setNoDelay(true);
        socket.setKeepAlive(true, 10000);
        const conn = { socket, buf: Buffer.alloc(0), session: null };
        socket.on('data', data => {
            conn.buf = Buffer.concat([conn.buf, data]);
            if (conn.buf.length > 1024 * 1024) { socket.destroy(); return; }
            for (;;) {
                const end = conn.buf.indexOf('\r\n\r\n');
                if (end === -1) break;
                const head = conn.buf.toString('utf8', 0, end).split('\r\n');
                const headers = {};
                for (const line of head.slice(1)) {
                    const i = line.indexOf(':');
                    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
                }
                const len = parseInt(headers['content-length'] || '0', 10) || 0;
                if (conn.buf.length < end + 4 + len) break;
                const body = conn.buf.subarray(end + 4, end + 4 + len);
                conn.buf = conn.buf.subarray(end + 4 + len);
                const [method, uri] = head[0].split(' ');
                try {
                    this.onRequest(conn, method, uri, headers, body);
                } catch (err) {
                    this.log(`❗ AirPlay request ${method} failed: ${err.message}`);
                    this.reply(conn, headers, 500, 'Internal Server Error');
                }
            }
        });
        // Senders say TEARDOWN when they stop; a connection that just drops is a failure.
        socket.on('close', () => this.endSession(conn.session, 'dropped the connection', false, true));
        socket.on('error', () => {});
    }

    reply(conn, req, code, text, extra = {}, body = '') {
        const lines = [`RTSP/1.0 ${code} ${text}`, `CSeq: ${req.cseq || 0}`, 'Server: AirTunes/105.1',
            'Audio-Jack-Status: connected; type=analog'];
        for (const [k, v] of Object.entries(extra)) lines.push(`${k}: ${v}`);
        const b = Buffer.from(body, 'utf8');
        if (b.length) lines.push(`Content-Length: ${b.length}`);
        if (!conn.socket.destroyed) conn.socket.write(Buffer.concat([Buffer.from(lines.join('\r\n') + '\r\n\r\n'), b]));
    }

    appleResponse(conn, challenge) {
        if (!challenge) return {};
        const data = Buffer.concat([Buffer.from(challenge, 'base64'), ipBytes(conn.socket.localAddress || '0.0.0.0'), this.mac]);
        const padded = Buffer.alloc(Math.max(32, data.length));
        data.copy(padded);
        const sig = crypto.privateEncrypt({ key: AIRPORT_KEY, padding: crypto.constants.RSA_PKCS1_PADDING }, padded);
        return { 'Apple-Response': sig.toString('base64').replace(/=+$/, '') };
    }

    onRequest(conn, method, uri, h, body) {
        const ok = (extra, text) => this.reply(conn, h, 200, 'OK', extra, text);
        const s = conn.session;
        switch (method) {
        case 'OPTIONS':
            ok({
                Public: 'ANNOUNCE, SETUP, RECORD, PAUSE, FLUSH, TEARDOWN, OPTIONS, GET_PARAMETER, SET_PARAMETER, POST, GET',
                ...this.appleResponse(conn, h['apple-challenge']),
            });
            return;
        case 'ANNOUNCE':
            this.announce(conn, h, body);
            return;
        case 'SETUP': {
            if (!s) return this.reply(conn, h, 455, 'Method Not Valid in This State');
            const transport = h.transport || '';
            if (/TCP/i.test(transport.split(';')[0])) return this.reply(conn, h, 461, 'Unsupported Transport');
            s.controlPort = +((transport.match(/control_port=(\d+)/) || [])[1] || 0);
            s.timingPort = +((transport.match(/timing_port=(\d+)/) || [])[1] || 0);
            s.startTiming();
            ok({
                Transport: `RTP/AVP/UDP;unicast;mode=record;server_port=${this.audioSock.address().port};` +
                    `control_port=${this.controlSock.address().port};timing_port=${this.timingSock.address().port}`,
                Session: '1',
            });
            return;
        }
        case 'RECORD':
            if (!s) return this.reply(conn, h, 455, 'Method Not Valid in This State');
            ok({});
            if (!s.recording) {
                s.recording = true;
                this.log(`📱 AirPlay: ${s.sender} is playing to the server.`);
            }
            return;
        case 'FLUSH': {
            ok({});
            if (!s) return;
            const m = (h['rtp-info'] || '').match(/rtptime=(\d+)/);
            s.flush(m ? Number(m[1]) >>> 0 : null);
            return;
        }
        case 'SET_PARAMETER':
            ok({});
            if (s) this.setParameter(s, h['content-type'] || '', body);
            return;
        case 'GET_PARAMETER':
            if (s && /volume/.test(body.toString())) {
                ok({ 'Content-Type': 'text/parameters' }, `volume: ${s.volumeDb.toFixed(6)}\r\n`);
            } else {
                ok({});
            }
            return;
        case 'TEARDOWN':
            ok({ Connection: 'close' });
            this.endSession(s, 'stopped');
            conn.session = null;
            return;
        case 'POST':
            return ok({});
        case 'GET':
            return this.reply(conn, h, 404, 'Not Found');
        default:
            this.reply(conn, h, 501, 'Not Implemented');
        }
    }

    announce(conn, h, body) {
        const sdp = body.toString('utf8');
        const attr = name => {
            const m = sdp.match(new RegExp(`^a=${name}:(.*)$`, 'mi'));
            return m ? m[1].trim() : null;
        };
        const rtpmap = attr('rtpmap') || '';
        const s = new Session(this, conn.socket);
        s.sender = h['x-apple-client-name'] || s.remote;
        if (/AppleLossless/i.test(rtpmap)) {
            const fmtp = (attr('fmtp') || '').trim();
            try {
                s.decoder = AlacDecoder.fromFmtp(fmtp);
            } catch (err) {
                return this.refuse(conn, h, 415, 'Unsupported Media Type',
                    `❗ AirPlay: ${s.sender} sent audio the server can't decode (${err.message}).`);
            }
            if (s.decoder.config.sampleRate !== RATE) {
                return this.refuse(conn, h, 415, 'Unsupported Media Type',
                    `❗ AirPlay: ${s.sender} sent ${s.decoder.config.sampleRate} Hz audio; only 44100 Hz is supported.`);
            }
            s.codec = 'alac';
        } else if (/L16\/44100\/2/i.test(rtpmap)) {
            s.codec = 'pcm';
        } else {
            return this.refuse(conn, h, 415, 'Unsupported Media Type',
                `❗ AirPlay: ${s.sender} offered an unsupported format (${rtpmap || 'unknown'}).`);
        }
        const rsaKey = attr('rsaaeskey');
        if (rsaKey) {
            try {
                s.aesKey = crypto.privateDecrypt({ key: AIRPORT_KEY, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING },
                    Buffer.from(rsaKey, 'base64'));
            } catch (err) {
                return this.refuse(conn, h, 400, 'Bad Request',
                    `❗ AirPlay: ${s.sender} sent an encryption key the server can't open.`);
            }
            s.aesIv = Buffer.from(attr('aesiv') || '', 'base64');
            if (s.aesIv.length !== 16 || s.aesKey.length !== 16) {
                return this.refuse(conn, h, 400, 'Bad Request', `❗ AirPlay: ${s.sender} sent a bad encryption key.`);
            }
        }
        const minLatency = Number(attr('min-latency'));
        if (minLatency > 0) s.latencyFrames = minLatency;

        const old = this.session;
        if (old) {
            if (old.socket !== conn.socket) {
                this.log(`📱 AirPlay: ${s.sender} took over from ${old.sender}.`);
                // The replaced sender may keep sending for a moment; when it shares an IP with
                // the new one (two apps on one Mac), only its ports tell them apart.
                const ports = [old.audioFrom, old.controlPort, old.timingPort].filter(Boolean).map(p => `${old.remote}:${p}`);
                ports.forEach(k => this.stale.add(k));
                setTimeout(() => ports.forEach(k => this.stale.delete(k)), 30000).unref();
                old.socket.destroy();
            }
            this.endSession(old, null, true);
        }
        conn.session = s;
        this.session = s;
        this.reply(conn, h, 200, 'OK');
        if (!old) this.emit('change');
        else if (old.socket !== conn.socket) this.emit('takeover');
    }

    setParameter(s, type, body) {
        if (/text\/parameters/i.test(type)) {
            const m = body.toString().match(/volume:\s*(-?[\d.]+)/);
            if (m) s.volumeDb = Number(m[1]);
        } else if (/x-dmap-tagged/i.test(type)) {
            try {
                const meta = parseDmap(body);
                if (meta.title || meta.artist) {
                    s.meta = meta;
                    this.log(`🎵 AirPlay: ${[meta.title, meta.artist].filter(Boolean).join(' – ')}`);
                }
            } catch (e) { /* bad metadata, ignore */ }
        }
    }

    // quiet: another session replaces this one at once, so the input doesn't change.
    // failed: it ended by error rather than the sender stopping (listeners get the error chime).
    endSession(s, why, quiet, failed) {
        if (!s || this.session !== s) return;
        s.stop();
        this.session = null;
        s.recording = false;
        this.lastGain = this.targetGain(s);
        if (quiet) return;
        if (why) this.log(`📱 AirPlay: ${s.sender} ${why}.`);
        this.lastEndError = !!failed;
        this.emit('change');
    }

    // A sender couldn't play: refused, or its audio couldn't be decoded.
    refuse(conn, h, code, text, message) {
        this.log(message);
        this.reply(conn, h, code, text);
        this.emit('streamError');
    }

    // ---- output

    // fn(Buffer) gets the AirPlay stream as 44.1 kHz s16le stereo, a little every 10 ms:
    // silence while nothing plays, so listeners see one continuous input.
    addSink(fn) {
        this.sinks.add(fn);
    }

    removeSink(fn) {
        this.sinks.delete(fn);
    }

    // The server's playout delay, re-read from config every few seconds rather than every tick.
    lead(t) {
        if (!this.leadCache || t - this.leadCache.at > 3000) this.leadCache = { at: t, ms: this.leadMs() };
        return this.leadCache.ms;
    }

    // The volume the sender has the stream at, 0 to 1.
    streamGain() {
        return this.session ? this.targetGain(this.session) : this.lastGain;
    }

    targetGain(s) {
        if (!this.settings.volume || !s) return 1;
        if (s.volumeDb <= -144) return 0;
        const db = Math.max(-30, Math.min(0, s.volumeDb));
        return db >= 0 ? 1 : Math.pow(10, db * (VOLUME_RANGE_DB / 30) / 20);
    }

    tick() {
        const t = now();
        if (this.outClock === null || t - this.outClock > 1000) this.outClock = t - TICK_MS; // first run or after a stall
        const s = this.session;
        const out = this.scratch;
        const maxFrames = out.length / 2;
        let n = 0;
        if (s) {
            s.retryResends(t);
            if (s.cursor !== null && t - s.lastPacketAt > STALL_MS && !s.queue.length) s.cursor = null;
            if (s.cursor === null && s.recording && s.queue.length) s.maybeStart(this.lead(t));
        }
        const msPerFrame = 1000 / RATE;
        for (let guard = 0; this.outClock <= t && n < maxFrames && guard < 64; guard++) {
            if (s && s.cursor !== null) {
                const lead = s.lead;
                const play = s.playTime(s.cursor);
                if (play !== null) {
                    const due = play - lead;            // when this frame should leave the server
                    const gap = due - this.outClock;
                    if (!s.aligned || Math.abs(gap) > JUMP_MS) {
                        // Line up exactly: drop what's already past, or pad with silence up to
                        // it (across ticks if need be). Small errors after that are left alone.
                        s.aligned = false;
                        if (gap < 0) {
                            s.skipTo(s.cursor + Math.round(-gap / msPerFrame));
                            s.aligned = true;
                            continue;
                        }
                        const pad = Math.round(gap / msPerFrame);
                        if (pad > 0) {
                            const k = Math.min(maxFrames - n, pad, Math.floor((t - this.outClock) / msPerFrame) + 1);
                            out.fill(0, n * 2, (n + k) * 2);
                            n += k;
                            this.outClock += k * msPerFrame;
                            if (pad > k) continue;
                        }
                        s.aligned = true;
                    }
                    const start = s.playTime(s.cursor) - lead;
                    const k = Math.min(maxFrames - n, Math.max(1, Math.floor((t - start) / msPerFrame) + 1));
                    s.take(out, n, k);
                    n += k;
                    this.outClock = s.playTime(s.cursor) - lead;
                    continue;
                }
            }
            const k = Math.min(maxFrames - n, Math.floor((t - this.outClock) / msPerFrame) + 1);
            out.fill(0, n * 2, (n + k) * 2);
            n += k;
            this.outClock += k * msPerFrame;
        }
        const playing = !!(s && s.cursor !== null && t - s.lastPacketAt < STALL_MS);
        if (playing !== this.wasPlaying) {
            this.wasPlaying = playing;
            this.emit('status');
        }
        if (!n || !this.sinks.size) return;

        // Sender's volume, ramped across the block so changes don't click. Full volume is a
        // plain copy, so the audio stays bit-exact.
        const target = this.targetGain(s);
        const from = this.gain;
        this.gain = target;
        if (from !== 1 || target !== 1) {
            for (let i = 0; i < n; i++) {
                const g = from + (target - from) * (i / n);
                for (let c = 0; c < 2; c++) {
                    const v = Math.round(out[i * 2 + c] * g);
                    out[i * 2 + c] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
                }
            }
        }
        const buf = PCM.toLE(out, n * 2);
        for (const fn of this.sinks) {
            try { fn(buf); } catch (err) { this.warnOnce(`❗ AirPlay output failed: ${err.message}`); }
        }
    }

    status() {
        const s = this.session;
        return {
            enabled: this.enabled,
            name: this.settings.name,
            connected: this.active,
            playing: this.wasPlaying,
            sender: s ? s.sender : null,
            title: s && s.meta.title || null,
            artist: s && s.meta.artist || null,
            album: s && s.meta.album || null,
            volumeDb: s ? s.volumeDb : null,
        };
    }
}

module.exports = { AirPlayReceiver, airplaySettings, AIRPLAY_RATE: RATE, AIRPLAY_CHANNELS: CHANNELS };
