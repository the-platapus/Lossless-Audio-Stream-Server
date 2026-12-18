'use strict';
// Google Cast plumbing: mDNS discovery and the Cast v2 channel (length-prefixed
// protobuf messages carrying JSON over TLS). Hand-written so it needs no npm packages.

const dgram = require('dgram');
const tls = require('tls');
const { EventEmitter } = require('events');

const SERVICE = '_googlecast._tcp.local';
const NS_CONN = 'urn:x-cast:com.google.cast.tp.connection';
const NS_HEARTBEAT = 'urn:x-cast:com.google.cast.tp.heartbeat';
const NS_RECEIVER = 'urn:x-cast:com.google.cast.receiver';
const NS_MEDIA = 'urn:x-cast:com.google.cast.media';
const DEFAULT_MEDIA_RECEIVER = 'CC1AD845';
const HEARTBEAT_MS = 5000;
const MAX_MESSAGE_BYTES = 64 * 1024;

// ------------------------------------------------------------------ discovery

function encodeName(name) {
    const parts = name.split('.').map(p => {
        const b = Buffer.from(p);
        return Buffer.concat([Buffer.from([b.length]), b]);
    });
    return Buffer.concat([...parts, Buffer.from([0])]);
}

function readName(buf, off) {
    const labels = [];
    let end = null;
    for (let guard = 0; guard < 128; guard++) {
        const n = buf[off];
        if (n === undefined) throw new RangeError('truncated name');
        if (n === 0) { off += 1; break; }
        if ((n & 0xc0) === 0xc0) {
            if (end === null) end = off + 2;
            off = buf.readUInt16BE(off) & 0x3fff;
            continue;
        }
        labels.push(buf.toString('utf8', off + 1, off + 1 + n));
        off += 1 + n;
    }
    return [labels.join('.'), end !== null ? end : off];
}

function parseResponse(buf, found, addrs) {
    const qd = buf.readUInt16BE(4);
    const records = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
    let off = 12;
    for (let i = 0; i < qd; i++) off = readName(buf, off)[1] + 4;
    const seen = [];
    for (let i = 0; i < records; i++) {
        let name;
        [name, off] = readName(buf, off);
        const type = buf.readUInt16BE(off);
        const len = buf.readUInt16BE(off + 8);
        off += 10;
        const rdata = buf.subarray(off, off + len);
        if (type === 16 && name.endsWith(SERVICE)) {
            const txt = {};
            for (let j = 0; j < rdata.length;) {
                const s = rdata.toString('utf8', j + 1, j + 1 + rdata[j]);
                const eq = s.indexOf('=');
                if (eq > 0) txt[s.slice(0, eq)] = s.slice(eq + 1);
                j += 1 + rdata[j];
            }
            (found[name] = found[name] || {}).txt = txt;
            seen.push(name);
        } else if (type === 33 && name.endsWith(SERVICE)) {
            const d = (found[name] = found[name] || {});
            d.port = rdata.readUInt16BE(4);
            d.host = readName(buf, off + 6)[0];
            seen.push(name);
        } else if (type === 1 && len === 4) {
            addrs[name] = Array.from(rdata).join('.');
        }
        off += len;
    }
    return seen;
}

// Ask the network for Cast devices. Resolves to [{ id, name, model, ip, port, group }].
function discover(timeoutMs = 3000) {
    return new Promise(resolve => {
        const query = Buffer.concat([
            Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
            encodeName(SERVICE),
            Buffer.from([0, 12, 0, 1]), // PTR, IN
        ]);
        const found = {};
        const addrs = {};
        const sources = {};
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        let sent = 0;
        let timer = null;
        const send = () => {
            if (sent++ < 3) sock.send(query, 5353, '224.0.0.251', () => {});
        };
        sock.on('message', (msg, rinfo) => {
            try {
                for (const name of parseResponse(msg, found, addrs)) {
                    if (!sources[name]) sources[name] = rinfo.address;
                }
            } catch (e) { /* malformed packet from someone else */ }
        });
        sock.on('error', () => finish());
        sock.bind(0, () => {
            try { sock.setMulticastTTL(255); } catch (e) { /* ignore */ }
            send();
            timer = setInterval(send, 700);
        });
        const finish = () => {
            clearInterval(timer);
            try { sock.close(); } catch (e) { /* already closed */ }
            const devices = Object.entries(found).map(([inst, d]) => {
                const txt = d.txt || {};
                return {
                    id: txt.id || inst,
                    name: txt.fn || inst.split('.')[0],
                    model: txt.md || '',
                    ip: addrs[d.host] || sources[inst],
                    port: d.port || 8009,
                    group: txt.md === 'Google Cast Group',
                };
            }).filter(d => d.ip);
            devices.sort((a, b) => a.name.localeCompare(b.name));
            resolve(devices);
        };
        setTimeout(finish, timeoutMs);
    });
}

// ------------------------------------------------------------------ Cast v2 channel

function varint(n) {
    const out = [];
    do {
        let b = n & 0x7f;
        n = Math.floor(n / 128);
        if (n) b |= 0x80;
        out.push(b);
    } while (n);
    return Buffer.from(out);
}

function readVarint(buf, i) {
    let val = 0;
    let mul = 1;
    for (;;) {
        const b = buf[i++];
        if (b === undefined) throw new RangeError('truncated varint');
        val += (b & 0x7f) * mul;
        mul *= 128;
        if (!(b & 0x80)) return [val, i];
    }
}

function strField(num, s) {
    const b = Buffer.from(s, 'utf8');
    return Buffer.concat([varint(num << 3 | 2), varint(b.length), b]);
}

// CastMessage: protocol_version=0, source_id, destination_id, namespace,
// payload_type=STRING, payload_utf8.
function encodeMessage(src, dst, ns, payload) {
    const body = Buffer.concat([
        varint(1 << 3), varint(0),
        strField(2, src), strField(3, dst), strField(4, ns),
        varint(5 << 3), varint(0),
        strField(6, payload),
    ]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    return Buffer.concat([len, body]);
}

function decodeMessage(body) {
    const fields = {};
    let i = 0;
    while (i < body.length) {
        let key;
        [key, i] = readVarint(body, i);
        const num = key >> 3;
        const wire = key & 7;
        if (wire === 0) {
            [fields[num], i] = readVarint(body, i);
        } else if (wire === 2) {
            let len;
            [len, i] = readVarint(body, i);
            fields[num] = body.subarray(i, i + len);
            i += len;
        } else {
            throw new Error(`unexpected wire type ${wire}`);
        }
    }
    return fields;
}

// One TLS connection to a Cast device. Emits 'message' (ns, payload, sourceId) and 'close'.
class CastChannel extends EventEmitter {
    constructor(ip, port) {
        super();
        this.requestId = 0;
        this.pending = new Map();
        this.buf = Buffer.alloc(0);
        this.closed = false;
        // Cast devices present self-signed certificates.
        this.sock = tls.connect({ host: ip, port, rejectUnauthorized: false });
        this.sock.setNoDelay(true);
        this.ready = new Promise((resolve, reject) => {
            this.sock.once('secureConnect', resolve);
            this.sock.once('error', reject);
        });
        this.sock.on('data', d => this.onData(d));
        this.sock.on('error', err => this.close(err));
        this.sock.on('close', () => this.close());
        this.sock.setTimeout(20000, () => this.close(new Error('the speaker stopped answering')));
        this.ready.then(() => {
            this.send('receiver-0', NS_CONN, { type: 'CONNECT' });
            this.heartbeat = setInterval(() => this.send('receiver-0', NS_HEARTBEAT, { type: 'PING' }), HEARTBEAT_MS);
        }, () => {});
    }

    send(dst, ns, msg) {
        if (this.closed) return null;
        if (ns !== NS_CONN && ns !== NS_HEARTBEAT) msg.requestId = ++this.requestId;
        this.sock.write(encodeMessage('sender-0', dst, ns, JSON.stringify(msg)));
        return msg.requestId || null;
    }

    // Send and wait for the reply carrying the same requestId.
    request(dst, ns, msg, timeoutMs = 10000) {
        return new Promise((resolve, reject) => {
            const id = this.send(dst, ns, msg);
            if (id === null) return reject(new Error('not connected'));
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`no answer to ${msg.type}`));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
        });
    }

    onData(data) {
        this.buf = this.buf.length ? Buffer.concat([this.buf, data]) : data;
        while (this.buf.length >= 4) {
            const len = this.buf.readUInt32BE(0);
            if (len > MAX_MESSAGE_BYTES) return this.close(new Error('oversized message'));
            if (this.buf.length < 4 + len) break;
            let fields;
            try {
                fields = decodeMessage(this.buf.subarray(4, 4 + len));
            } catch (e) {
                return this.close(e);
            }
            this.buf = this.buf.subarray(4 + len);
            const ns = fields[4] ? fields[4].toString() : '';
            const src = fields[2] ? fields[2].toString() : '';
            let payload = {};
            try { payload = JSON.parse(fields[6] ? fields[6].toString() : '{}'); } catch (e) { /* binary or junk */ }
            if (ns === NS_HEARTBEAT) {
                if (payload.type === 'PING') this.sock.write(encodeMessage('sender-0', src, NS_HEARTBEAT, '{"type":"PONG"}'));
                continue;
            }
            if (ns === NS_CONN && payload.type === 'CLOSE' && src === 'receiver-0') {
                this.close(new Error('the speaker closed the connection'));
                return;
            }
            const waiter = payload.requestId && this.pending.get(payload.requestId);
            if (waiter) {
                this.pending.delete(payload.requestId);
                clearTimeout(waiter.timer);
                waiter.resolve(payload);
            }
            this.emit('message', ns, payload, src);
        }
        this.buf = Buffer.from(this.buf);
    }

    close(err) {
        if (this.closed) return;
        this.closed = true;
        clearInterval(this.heartbeat);
        for (const w of this.pending.values()) {
            clearTimeout(w.timer);
            w.reject(err || new Error('connection closed'));
        }
        this.pending.clear();
        this.sock.destroy();
        this.emit('close', err);
    }
}

module.exports = {
    encodeName,
    readName,
    discover,
    CastChannel,
    NS_CONN,
    NS_RECEIVER,
    NS_MEDIA,
    DEFAULT_MEDIA_RECEIVER,
};
