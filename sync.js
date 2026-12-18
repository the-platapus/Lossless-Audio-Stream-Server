'use strict';
// Synced mode: one shared capture, cut into timestamped PCM chunks and sent over a
// WebSocket. Each chunk says when (on the server's clock) it should come out of the
// speaker; clients ping the server to line their clocks up and schedule accordingly.
// Plain RFC 6455 WebSocket code, so it needs no extra npm packages.

const crypto = require('crypto');
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');
const { AIRPLAY_RATE, AIRPLAY_CHANNELS } = require('./airplay');
const { chimeSettings, renderChime, mixChime } = require('./chimes');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const HEADER_BYTES = 16;            // Float64 playAt (ms), Uint32 seq, Uint16 epoch, Uint16 frames
const CHANNELS = 2;
const LAG_WINDOW_MS = 20000;        // window for the capture-lag lower envelope
const LAG_WARMUP_MS = 3000;         // let the timeline settle freely while capture starts up
const LAG_MAX_SLEW = 200e-6;        // then move it at most 200 ppm, well inside what clients can follow
const LAG_REBASE_MS = 250;          // beyond this, jump (clients restart) instead of sliding
const CLIENT_TIMEOUT_MS = 15000;    // drop clients that stop pinging (a locked iPod, say)
const IDLE_STOP_MS = 5000;          // stop capturing this long after the last client leaves
const MAX_BACKLOG_MS = 2000;        // stop feeding a client whose socket falls this far behind
const MAX_MESSAGE_BYTES = 64 * 1024;
const CHIME_LEAD_S = 0.3;           // leave listeners time to restart after an input switch
const ERROR_CHIME_GAP_MS = 10000;   // at most one error chime this often, so a failure loop doesn't nag

const now = () => performance.now();

function syncSettings(config) {
    const s = config.sync || {};
    const clamp = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
    return {
        rate: clamp(s.rate, 8000, 96000, 44100),
        delayMs: clamp(s.delayMs, 200, 10000, 1000),
        chunkFrames: clamp(s.chunkFrames, 256, 16384, 4096),
        input: Array.isArray(s.input) ? s.input.map(String) : null,
    };
}

// The capture half of config.ffmpeg: everything up to and including "-i <device>",
// so synced mode listens to the same input as /stream.
function captureInput(config, settings) {
    if (settings.input) return settings.input;
    if (!config.selectedDevice) return null;
    const args = config.ffmpeg || [];
    const i = args.indexOf('-i');
    if (i === -1 || i + 1 >= args.length) return null;
    const input = args.slice(0, i + 2);
    const f = input.lastIndexOf('-f', i);
    const driver = f === -1 ? null : input[f + 1];
    // DirectShow buffers 500 ms by default; 50 ms makes chunks arrive evenly.
    if (driver === 'dshow' && !input.includes('-audio_buffer_size')) {
        input.splice(i, 0, '-audio_buffer_size', '50');
    }
    // PulseAudio (and PipeWire) hand over about 40 ms at a time, sometimes 85; 20 ms
    // fragments (bytes, at 48 kHz stereo) arrive every 10 ms instead.
    if (driver === 'pulse' && !input.includes('-fragment_size')) {
        input.splice(i, 0, '-fragment_size', '3840');
    }
    return input;
}

function wsFrame(opcode, payload) {
    const len = payload.length;
    let header;
    if (len < 126) {
        header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | opcode;
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | opcode;
        header[1] = 127;
        header.writeUInt32BE(0, 2);
        header.writeUInt32BE(len, 6);
    }
    return Buffer.concat([header, payload]);
}

class SyncHub {
    constructor({ loadConfig, log, airplay }) {
        this.loadConfig = loadConfig;
        this.log = log;
        this.airplay = airplay || null;
        this.clients = new Set();
        this.taps = new Set();      // in-process listeners such as Cast speakers
        this.capture = null;        // { kind: 'device' | 'airplay', stop() }
        this.settings = null;
        this.epoch = 0;
        this.ring = [];
        this.idleTimer = null;
        this.chimes = [];           // { at: stream frame, pcm, volume, gain } waiting to be mixed in
        this.lastErrorChime = -Infinity;
        this.errorPending = false;  // the input died; chime once it's back
        if (this.airplay) {
            this.airplay.on('change', () => this.onSourceChange());
            this.airplay.on('takeover', () => this.chime('connected'));
            this.airplay.on('streamError', () => this.chime('error'));
        }
    }

    attach(server) {
        server.on('upgrade', (req, socket, head) => {
            const path = (req.url || '').split('?')[0];
            const key = req.headers['sec-websocket-key'];
            if (path !== '/sync' || (req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key) {
                socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
                return;
            }
            this.accept(req, socket, head, key);
        });
        setInterval(() => this.reapClients(), 5000).unref();
    }

    accept(req, socket, head, key) {
        const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
        socket.write('HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
        socket.setNoDelay(true); // pings must not sit in Nagle's buffer

        const client = {
            socket,
            buf: Buffer.alloc(0),
            frag: null,
            fragOp: 0,
            lastSeen: now(),
            addr: req.socket.remoteAddress,
        };
        this.clients.add(client);
        socket.on('data', data => this.onData(client, data));
        socket.on('close', () => this.drop(client));
        socket.on('error', () => this.drop(client));
        this.log(`🔗 Synced listener joined: ${client.addr} (${this.clients.size} listening)`);

        this.cancelIdleStop();
        if (!this.capture && !this.startCapture()) {
            this.sendText(client, JSON.stringify({ type: 'error', message: 'No audio input selected.' }));
            this.drop(client, true);
            return;
        }
        this.sendText(client, JSON.stringify({
            type: 'hello',
            rate: this.settings.rate,
            channels: CHANNELS,
            chunkFrames: this.settings.chunkFrames,
            delayMs: this.settings.delayMs,
            epoch: this.epoch,
        }));
        // Late joiners get the chunks that are still in the future, so they start at once.
        const soon = now() + 50;
        for (const c of this.ring) {
            if (c.playAt > soon) socket.write(c.frame);
        }
        if (head && head.length) this.onData(client, head);
    }

    onData(client, data) {
        const t = now();
        client.lastSeen = t;
        let buf = client.buf.length ? Buffer.concat([client.buf, data]) : data;
        while (buf.length >= 2) {
            const fin = buf[0] & 0x80;
            const op = buf[0] & 0x0f;
            const masked = buf[1] & 0x80;
            let len = buf[1] & 0x7f;
            let off = 2;
            if (len === 126) {
                if (buf.length < 4) break;
                len = buf.readUInt16BE(2);
                off = 4;
            } else if (len === 127) {
                if (buf.length < 10) break;
                len = buf.readUInt32BE(6);
                off = 10;
            }
            if (len > MAX_MESSAGE_BYTES) {
                this.drop(client);
                return;
            }
            const maskLen = masked ? 4 : 0;
            if (buf.length < off + maskLen + len) break;
            const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
            if (masked) {
                for (let i = 0; i < len; i++) payload[i] ^= buf[off + (i & 3)];
            }
            buf = buf.subarray(off + maskLen + len);

            if (op === 0x0) { // continuation
                if (!client.frag) continue;
                client.frag = Buffer.concat([client.frag, payload]);
                if (fin) {
                    this.onMessage(client, client.fragOp, client.frag, t);
                    client.frag = null;
                }
            } else if (op === 0x1 || op === 0x2) {
                if (fin) {
                    this.onMessage(client, op, payload, t);
                } else {
                    client.frag = payload;
                    client.fragOp = op;
                }
            } else if (op === 0x8) { // close
                client.socket.write(wsFrame(0x8, payload.subarray(0, 2)));
                this.drop(client, true);
                return;
            } else if (op === 0x9) { // ping
                client.socket.write(wsFrame(0xA, payload));
            }
        }
        client.buf = Buffer.from(buf);
    }

    onMessage(client, op, payload, receivedAt) {
        if (op !== 0x1) return;
        const msg = payload.toString('utf8');
        // "p<client time>" -> "o<client time> <server time>"; the client does the NTP-style math.
        if (msg.charAt(0) === 'p') this.sendText(client, `o${msg.slice(1)} ${receivedAt.toFixed(3)}`);
    }

    sendText(client, text) {
        if (!client.socket.destroyed) client.socket.write(wsFrame(0x1, Buffer.from(text, 'utf8')));
    }

    drop(client, graceful) {
        if (!this.clients.delete(client)) return;
        if (graceful) client.socket.end(); // let queued frames (close, error) go out first
        else client.socket.destroy();
        this.log(`👋 Synced listener left: ${client.addr} (${this.clients.size} listening)`);
        this.idleCheck();
    }

    // Subscribe in-process: fn({ playAt, seq, epoch, frames, pcm }) gets every chunk,
    // starting with those still in the future. False if there is no input to capture.
    addTap(fn) {
        this.taps.add(fn);
        this.cancelIdleStop();
        if (!this.capture && !this.startCapture()) {
            this.taps.delete(fn);
            return false;
        }
        const soon = now() + 50;
        for (const c of this.ring) {
            if (c.playAt > soon) fn(c);
        }
        return true;
    }

    removeTap(fn) {
        if (this.taps.delete(fn)) this.idleCheck();
    }

    get listeners() {
        return this.clients.size + this.taps.size;
    }

    cancelIdleStop() {
        clearTimeout(this.idleTimer);
        this.idleTimer = null;
    }

    idleCheck() {
        if (this.listeners === 0 && this.capture) {
            clearTimeout(this.idleTimer);
            this.idleTimer = setTimeout(() => {
                if (this.listeners === 0) this.stopCapture();
            }, IDLE_STOP_MS);
        }
    }

    reapClients() {
        const t = now();
        for (const c of this.clients) {
            if (t - c.lastSeen > CLIENT_TIMEOUT_MS) this.drop(c);
        }
    }

    // AirPlay while a sender is connected (or when there's no other input), else the
    // capture device.
    chooseSource(config, settings) {
        const input = captureInput(config, settings);
        const ap = this.airplay;
        if (ap && ap.enabled && (ap.active || !input)) return { kind: 'airplay' };
        return input ? { kind: 'device', input } : null;
    }

    startCapture() {
        const config = this.loadConfig();
        this.settings = syncSettings(config);
        const src = this.chooseSource(config, this.settings);
        if (!src) return false;

        const { rate, delayMs } = this.settings;
        this.epoch = (this.epoch + 1) & 0xffff;
        this.seq = 0;
        this.t0 = null;
        this.lag = 0;
        this.lagWindow = [];
        this.pending = Buffer.alloc(0);
        this.ring = [];
        this.chimes = [];
        const cap = { kind: src.kind, stop: null };
        this.capture = cap;
        const label = src.kind === 'airplay' ? 'AirPlay' : 'capture';

        // AirPlay at the same rate goes straight in, untouched.
        if (src.kind === 'airplay' && rate === AIRPLAY_RATE) {
            const sink = data => this.onPcm(cap, data);
            this.airplay.addSink(sink);
            cap.stop = () => this.airplay.removeSink(sink);
            this.log(`🎚️ Synced ${label} started: ${rate} Hz PCM, ${delayMs} ms playout delay`);
            this.chimeIfInputFailed();
            return true;
        }

        const input = src.kind === 'airplay'
            ? ['-f', 's16le', '-ar', String(AIRPLAY_RATE), '-ac', String(AIRPLAY_CHANNELS), '-i', 'pipe:0']
            : src.input;
        const args = ['-hide_banner', '-nostats', '-loglevel', 'error', ...input,
            '-ac', String(CHANNELS), '-ar', String(rate), '-f', 's16le', 'pipe:1'];
        const ff = spawn('ffmpeg', args);
        let sink = null;
        if (src.kind === 'airplay') {
            sink = data => { if (ff.stdin.writable) ff.stdin.write(data); };
            ff.stdin.on('error', () => {});
            this.airplay.addSink(sink);
        }
        cap.stop = () => {
            if (sink) this.airplay.removeSink(sink);
            ff.kill('SIGINT');
        };
        ff.stdout.on('data', data => this.onPcm(cap, data));
        ff.stderr.on('data', data => this.log(`❗ FFmpeg (synced): ${data.toString().trim()}`));
        ff.on('error', err => this.log(`❗ Could not start FFmpeg for synced mode: ${err.message}`));
        ff.on('close', code => {
            if (sink) this.airplay.removeSink(sink);
            if (this.capture !== cap) return;
            this.capture = null;
            this.log(`⏹️ Synced ${label} ended (code ${code}).`);
            if (this.listeners) {
                this.errorPending = true;
                setTimeout(() => {
                    if (this.listeners && !this.capture) this.startCapture();
                }, 3000);
            }
        });
        this.log(`🎚️ Synced ${label} started: ${rate} Hz PCM, ${delayMs} ms playout delay`);
        this.chimeIfInputFailed();
        return true;
    }

    // The input died while people were listening: tell them with the error chime once it's back.
    chimeIfInputFailed() {
        if (!this.errorPending) return;
        this.errorPending = false;
        this.chime('error');
    }

    stopCapture(message) {
        this.cancelIdleStop();
        if (!this.capture) return;
        const cap = this.capture;
        this.capture = null;
        cap.stop();
        this.ring = [];
        this.log(message || '⏹️ Synced capture stopped, nobody is listening.');
    }

    // An AirPlay sender connected or left: switch inputs if need be (listeners see a new
    // epoch and restart cleanly on the new stream), then chime.
    onSourceChange() {
        if (!this.capture) return;
        const config = this.loadConfig();
        const src = this.chooseSource(config, syncSettings(config));
        if (!src || src.kind !== this.capture.kind) {
            this.stopCapture(src
                ? `🔀 Synced Mode switching to ${src.kind === 'airplay' ? 'AirPlay' : 'the capture input'}.`
                : '⏹️ Synced capture stopped, no input left.');
            if (src && this.listeners) this.startCapture();
        }
        const ap = this.airplay;
        if (ap && ap.active) this.chime('connected');
        else if (!(ap && ap.lastEndError && this.chime('error'))) this.chime('disconnected');
    }

    // Mix a status chime into the stream a moment from now. False if it won't play.
    chime(name) {
        if (!this.capture || !this.settings) return false;
        const cfg = chimeSettings(this.loadConfig());
        if (!cfg.enabled || cfg.volume <= 0) return false;
        if (name === 'error') {
            if (now() - this.lastErrorChime < ERROR_CHIME_GAP_MS) return false;
            this.lastErrorChime = now();
        }
        const pcm = renderChime(name, this.settings.rate);
        if (!pcm) return false;
        if (this.chimes.length >= 3) return false;
        // One after another rather than on top of each other.
        const last = this.chimes[this.chimes.length - 1];
        const at = Math.max((this.seq + 1) * this.settings.chunkFrames + Math.round(this.settings.rate * CHIME_LEAD_S),
            last ? last.at + last.pcm.length + Math.round(this.settings.rate * 0.1) : 0);
        this.chimes.push({ at, pcm, volume: cfg.volume, gain: null });
        return true;
    }

    // How loud the stream is turned up, 0 to 1: the AirPlay sender's volume while AirPlay is
    // the input (the last sender's, once it has left), else full.
    streamGain() {
        if (this.capture && this.capture.kind === 'airplay' && this.airplay) return this.airplay.streamGain();
        return 1;
    }

    onPcm(cap, data) {
        if (this.capture !== cap) return;
        const arrival = now();
        const chunkBytes = this.settings.chunkFrames * CHANNELS * 2;
        this.pending = this.pending.length ? Buffer.concat([this.pending, data]) : data;
        while (this.pending.length >= chunkBytes) {
            this.emitChunk(this.pending.subarray(0, chunkBytes), arrival);
            this.pending = this.pending.subarray(chunkBytes);
        }
        this.pending = Buffer.from(this.pending);
    }

    emitChunk(pcm, arrival) {
        const { rate, chunkFrames, delayMs } = this.settings;
        const msPerChunk = chunkFrames / rate * 1000;
        const k = this.seq++;
        const nominalEnd = (k + 1) * msPerChunk;
        if (this.t0 === null) this.t0 = arrival - nominalEnd;

        // How late this chunk is against a perfect clock. Chunks arrive late by jitter but
        // never early, so the lower envelope of this follows the capture card's clock
        // (which drifts against ours) without passing the jitter on to the timestamps.
        const e = arrival - (this.t0 + nominalEnd);
        const win = this.lagWindow;
        while (win.length && win[win.length - 1].e >= e) win.pop();
        win.push({ k, e });
        const windowChunks = Math.ceil(LAG_WINDOW_MS / msPerChunk);
        while (win[0].k <= k - windowChunks) win.shift();
        // Capture stalled long enough to eat most of the playout delay: rebase on this chunk
        // rather than wait for the window to forget the old timing.
        if (e - this.lag > delayMs * 0.6) win.splice(0, win.length, { k, e });
        // The timestamps' speed is what clients follow, so changes to lag are slewed:
        // free during warm-up (FFmpeg often bursts at start), then at most 200 ppm.
        const target = win[0].e;
        if (nominalEnd < LAG_WARMUP_MS || Math.abs(target - this.lag) > LAG_REBASE_MS) {
            this.lag = target;
        } else {
            const maxStep = msPerChunk * LAG_MAX_SLEW;
            this.lag += Math.max(-maxStep, Math.min(maxStep, target - this.lag));
        }

        const playAt = this.t0 + k * msPerChunk + this.lag + delayMs;
        const payload = Buffer.allocUnsafe(HEADER_BYTES + pcm.length);
        payload.writeDoubleLE(playAt, 0);
        payload.writeUInt32LE(k >>> 0, 8);
        payload.writeUInt16LE(this.epoch, 12);
        payload.writeUInt16LE(chunkFrames, 14);
        pcm.copy(payload, HEADER_BYTES);
        if (this.chimes.length) {
            const start = k * chunkFrames;
            this.chimes = this.chimes.filter(c => {
                if (c.at >= start + chunkFrames) return true;
                // Level is set when the chime starts, so a sender's volume, sent just after it
                // connects, counts.
                if (c.gain === null) c.gain = c.volume * this.streamGain();
                return !mixChime(c.pcm, c.at, c.gain, payload, HEADER_BYTES, start, chunkFrames);
            });
        }
        const frame = wsFrame(0x2, payload);
        const chunk = { playAt, seq: k, epoch: this.epoch, frames: chunkFrames, pcm: payload.subarray(HEADER_BYTES), frame };

        this.ring.push(chunk);
        while (this.ring.length && this.ring[0].playAt < arrival) this.ring.shift();

        const backlogLimit = rate * CHANNELS * 2 * MAX_BACKLOG_MS / 1000;
        for (const c of this.clients) {
            // A client this far behind will see a gap in seq and restart cleanly.
            if (c.socket.writableLength > backlogLimit) continue;
            c.socket.write(frame);
        }
        for (const fn of this.taps) {
            try {
                fn(chunk);
            } catch (err) {
                this.log(`❗ Synced output failed: ${err.message}`);
            }
        }
    }
}

module.exports = { SyncHub, syncSettings, captureInput };
