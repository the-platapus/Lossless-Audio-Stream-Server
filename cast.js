'use strict';
// Google Cast output: plays the synced stream on Cast speakers, groups and stereo pairs
// through their built-in media player, so there is no receiver app to register.
//
// The speaker buffers on its own terms, so the server keeps it in step from outside.
// It sends an endless WAV, asks the speaker how far into it it is, and from that works
// out when each frame it sends will be heard. Then it picks which captured audio goes
// into those frames, so the speaker plays each sample at the same moment as the browsers.

const crypto = require('crypto');
const dgram = require('dgram');
const { performance } = require('perf_hooks');
const P = require('./cast-protocol');

const now = () => performance.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));

const BYTES_PER_FRAME = 4;          // s16le stereo
const POLL_FAST_MS = 300;           // status polling while locking on
const POLL_MS = 1000;               // and once locked
const LOCK_SAMPLES = 5;             // replies needed before steering
const OFFSET_WINDOW = 20;           // replies kept for picking the best one
const AGE_PENALTY = 0.0001;         // ms of round trip a sample loses per ms of age
const JUMP_MS = 30;                 // a playback jump bigger than this means a stall or seek
const HARD_RESYNC_MS = 40;          // beyond this, skip or pad instead of steering
const DEADBAND_MS = 1;
const TREND_WINDOW_MS = 90000;      // history used to measure the speaker's clock speed
const TREND_MIN_SPAN_MS = 20000;    // and how much of it is needed first
const MAX_DRIFT = 0.0005;           // crystals are within 100 ppm or so; ignore wilder fits
const CORR_TIME_S = 4;              // steer out an error over about this long
const MAX_CORR = 0.001;             // at most 0.1% faster or slower
const RECONNECT_MS = 5000;          // first retry; doubles up to a minute
const MAX_UNSENT_S = 15;            // the speaker stopped reading if this much piles up
const HELD_INPUT_S = 2;             // audio kept while the speaker has not connected yet
const SCAN_MAX_AGE_MS = 30000;

function wavHeader(rate) {
    // Sizes of 0xFFFFFFFF mean "until the stream ends".
    const h = Buffer.alloc(44);
    h.write('RIFF', 0);
    h.writeUInt32LE(0xffffffff, 4);
    h.write('WAVE', 8);
    h.write('fmt ', 12);
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);                     // PCM
    h.writeUInt16LE(2, 22);                     // stereo
    h.writeUInt32LE(rate, 24);
    h.writeUInt32LE(rate * BYTES_PER_FRAME, 28);
    h.writeUInt16LE(BYTES_PER_FRAME, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36);
    h.writeUInt32LE(0xffffffff, 40);
    return h;
}

// Our address on the interface that reaches the speaker.
function localAddressTowards(ip) {
    return new Promise(resolve => {
        const s = dgram.createSocket('udp4');
        s.connect(9, ip, err => {
            let addr = null;
            if (!err) {
                try { addr = s.address().address; } catch (e) { /* not connected */ }
            }
            s.close();
            resolve(addr);
        });
    });
}

function findApp(status) {
    const apps = (status && status.status && status.status.applications) || [];
    return apps.find(a => a.appId === P.DEFAULT_MEDIA_RECEIVER) || null;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

class CastOutput {
    constructor(manager, device) {
        this.m = manager;
        this.device = device;
        this.wanted = true;
        this.token = crypto.randomBytes(12).toString('hex');
        this.channel = null;
        this.app = null;
        this.mediaSession = null;
        this.playerState = null;
        this.res = null;
        this.pollTimer = null;
        this.retryTimer = null;
        this.volume = null;
        this.resyncs = 0;
        this.failures = 0;
        this.drift = 0;         // ms the offset moves per ms: the speaker's clock error, kept across restarts
        this.state = 'connecting';
        this.message = 'Connecting…';
        this.trimMs = manager.trimFor(device.id);
        this.tap = chunk => this.onChunk(chunk);
        this.rate = 0;
        this.resetInput();
        this.resetClock();
    }

    // ---------------------------------------------------------------- lifecycle

    start() {
        if (!this.m.hub.addTap(this.tap)) {
            this.wanted = false;
            this.setState('error', 'No audio input selected.');
            return false;
        }
        this.rate = this.m.hub.settings.rate;
        this.connect();
        return true;
    }

    stop(message) {
        this.wanted = false;
        clearTimeout(this.retryTimer);
        if (this.channel && this.app) {
            this.channel.send('receiver-0', P.NS_RECEIVER, { type: 'STOP', sessionId: this.app.sessionId });
            const ch = this.channel;
            setTimeout(() => ch.close(), 500); // let the STOP go out first
            this.channel = null;
        }
        this.teardown();
        this.m.hub.removeTap(this.tap);
        this.setState('stopped', message || 'Stopped.');
    }

    teardown() {
        clearTimeout(this.pollTimer);
        this.pollTimer = null;
        const ch = this.channel;
        this.channel = null; // first, so its close event is not taken for a failure
        if (ch) ch.close();
        this.app = null;
        this.mediaSession = null;
        this.playerState = null;
        if (this.res) this.res.end();
        this.res = null;
        this.resetClock();
    }

    fail(message) {
        if (!this.wanted) return;
        if (this.failures++ === 0) {
            this.m.log(`❗ Cast ${this.device.name}: ${message} Retrying until it answers.`);
            this.m.hub.chime('error');
        }
        this.teardown();
        this.setState('retrying', `${message} Retrying…`);
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
            if (this.wanted) this.connect();
        }, Math.min(60000, RECONNECT_MS * 2 ** Math.min(this.failures - 1, 4)));
    }

    retryNow() {
        clearTimeout(this.retryTimer);
        this.failures = 0;
        this.connect();
    }

    setState(state, message) {
        this.state = state;
        this.message = message;
    }

    async connect() {
        if (this.channel) {
            const old = this.channel;
            this.channel = null; // its heartbeat would keep it open forever
            old.close();
        }
        this.setState('connecting', 'Connecting…');
        const ch = new P.CastChannel(this.device.ip, this.device.port);
        this.channel = ch;
        ch.on('message', (ns, payload) => {
            if (ch === this.channel) this.onMessage(ns, payload);
        });
        ch.on('close', err => {
            if (ch === this.channel) this.fail(err ? `${err.message}.` : 'Lost the connection.');
        });
        try {
            await ch.ready;
            const launched = await ch.request('receiver-0', P.NS_RECEIVER,
                { type: 'LAUNCH', appId: P.DEFAULT_MEDIA_RECEIVER }, 20000);
            if (launched.type === 'LAUNCH_ERROR') throw new Error(`The speaker would not start its player (${launched.reason || 'no reason given'}).`);
            let app = findApp(launched);
            for (let i = 0; !app && i < 20 && ch === this.channel; i++) {
                await sleep(500);
                app = findApp(await ch.request('receiver-0', P.NS_RECEIVER, { type: 'GET_STATUS' }));
            }
            if (ch !== this.channel) return;
            if (!app) throw new Error('The speaker did not start its player.');
            this.app = app;
            this.noteVolume(launched);
            ch.send(app.transportId, P.NS_CONN, { type: 'CONNECT' });

            const host = await localAddressTowards(this.device.ip);
            if (!host) throw new Error('No network route to the speaker.');
            const url = `http://${host}:${this.m.port}/cast/stream/${this.token}.wav`;
            this.setState('loading', 'Starting playback…');
            const loaded = await ch.request(app.transportId, P.NS_MEDIA, {
                type: 'LOAD',
                autoplay: true,
                currentTime: 0,
                media: {
                    contentId: url,
                    contentType: 'audio/wav',
                    streamType: 'LIVE',
                    metadata: { metadataType: 3, title: 'Lossless Audio Stream', artist: 'Synced Mode' },
                },
            }, 30000);
            if (ch !== this.channel) return;
            if (loaded.type !== 'MEDIA_STATUS' || !loaded.status || !loaded.status.length) {
                throw new Error(`The speaker refused the stream (${loaded.type}${loaded.reason ? `, ${loaded.reason}` : ''}).`);
            }
            this.mediaSession = loaded.status[0].mediaSessionId;
            this.onMediaStatus(loaded);
            this.m.log(`📡 Casting to ${this.device.name}`);
            this.failures = 0;
            this.schedulePoll(0);
        } catch (err) {
            if (ch === this.channel) this.fail(err.message);
        }
    }

    // ---------------------------------------------------------------- messages from the speaker

    onMessage(ns, payload) {
        if (ns === P.NS_RECEIVER && payload.type === 'RECEIVER_STATUS') {
            this.noteVolume(payload);
            const apps = (payload.status && payload.status.applications) || [];
            if (this.app && !apps.some(a => a.sessionId === this.app.sessionId)) {
                this.m.log(`📡 ${this.device.name} was stopped on the speaker or taken over by another app.`);
                this.m.release(this, 'Stopped on the speaker.');
            }
        } else if (ns === P.NS_MEDIA && payload.type === 'MEDIA_STATUS' && !payload.requestId) {
            this.onMediaStatus(payload);
        }
    }

    noteVolume(payload) {
        const vol = payload && payload.status && payload.status.volume;
        if (vol && typeof vol.level === 'number') this.volume = vol.level;
    }

    onMediaStatus(payload, t1, t4) {
        const st = (payload.status || []).find(s => s.mediaSessionId === this.mediaSession);
        if (!st) return;
        const state = st.playerState;
        if (state === 'IDLE') {
            const why = st.idleReason;
            if (why === 'INTERRUPTED' || why === 'CANCELLED') {
                this.m.log(`📡 ${this.device.name} was taken over by another app.`);
                this.m.release(this, 'Taken over by another app.');
            } else if (why === 'ERROR') {
                this.fail('The speaker could not play the stream.');
            } else if (why) {
                this.fail(`Playback ended on the speaker (${why.toLowerCase()}).`);
            }
            return;
        }
        if (state !== this.playerState) {
            if (state !== 'PLAYING') this.resetClock(); // it will resume from a new point
            this.playerState = state;
        }
        if (state === 'PLAYING' && t1 !== undefined && st.currentTime > 0) this.addSample(t1, t4, st.currentTime);
        this.describe();
    }

    describe() {
        if (this.playerState === 'PAUSED') this.setState('paused', 'Paused on the speaker.');
        else if (this.playerState === 'BUFFERING' || !this.playerState) this.setState('buffering', 'Buffering…');
        else if (!this.locked) this.setState('locking', 'Lining up…');
        else this.setState('playing', `In sync (${this.errSmooth >= 0 ? '+' : ''}${this.errSmooth.toFixed(1)} ms)`);
    }

    schedulePoll(delay) {
        clearTimeout(this.pollTimer);
        this.pollTimer = setTimeout(() => this.poll(), delay);
    }

    async poll() {
        const ch = this.channel;
        if (!ch || !this.app || this.mediaSession === null) return;
        const t1 = now();
        try {
            const reply = await ch.request(this.app.transportId, P.NS_MEDIA,
                { type: 'GET_STATUS', mediaSessionId: this.mediaSession }, 5000);
            if (ch !== this.channel) return;
            this.onMediaStatus(reply, t1, now());
        } catch (err) {
            if (ch !== this.channel) return;
        }
        if (this.channel === ch) this.schedulePoll(this.locked ? POLL_MS : POLL_FAST_MS);
    }

    // ---------------------------------------------------------------- the speaker's clock

    resetClock() {
        this.samples = [];      // recent status replies { a, rtt, t }
        this.best = null;       // the one the offset is taken from
        this.rttMs = null;
        this.locked = false;
        this.jumps = 0;
        this.errSmooth = 0;
        this.freshErr = true;
        this.trend = [];        // replies over the last 90 s, for the drift fit
    }

    // One status reply: the speaker was at stream time ct somewhere between t1 and t4,
    // so stream time 0 is heard at about (t1 + t4) / 2 - ct, give or take rtt / 2.
    addSample(t1, t4, ct) {
        const rtt = t4 - t1;
        const a = (t1 + t4) / 2 - ct * 1000;
        if (this.best) {
            // A stall or a seek moves where stream time 0 lands; jitter only widens rtt.
            const expected = this.offsetAt(t4);
            if (Math.abs(a - expected) > rtt / 2 + this.best.rtt / 2 + JUMP_MS) {
                if (++this.jumps < 2) return; // could be a one-off hiccup
                this.m.log(`📡 ${this.device.name}: playback jumped ${(a - expected).toFixed(0)} ms, lining up again.`);
                this.samples = [];
                this.trend = [];
                this.locked = false;
            }
            this.jumps = 0;
        }
        const sample = { a, rtt, t: t4 };
        this.samples.push(sample);
        if (this.samples.length > OFFSET_WINDOW) this.samples.shift();
        this.trend.push(sample);
        while (this.trend[0].t < t4 - TREND_WINDOW_MS) this.trend.shift();

        // The fastest reply is the most precise. Older ones are carried forward at the
        // measured drift, and lose a little credit with age in case the drift is off.
        let best = null;
        let bestScore = Infinity;
        for (const smp of this.samples) {
            const score = smp.rtt + (t4 - smp.t) * AGE_PENALTY;
            if (score < bestScore) {
                bestScore = score;
                best = smp;
            }
        }
        this.best = best;
        this.rttMs = best.rtt;
        if (!this.locked && this.samples.length >= LOCK_SAMPLES) {
            this.locked = true;
            this.freshErr = true;
        }
        this.updateDrift();
    }

    // Server time at which stream time 0 is heard, as of time t.
    offsetAt(t) {
        return this.best.a + this.drift * (t - this.best.t);
    }

    // A speaker whose clock runs fast plays our frames sooner and sooner, so the offset
    // slides. Its slope over a minute or so, fitted to the fastest replies, is fed into
    // the steering and the offset, leaving the error loop only noise to deal with.
    updateDrift() {
        const trend = this.trend;
        if (trend.length < 10 || trend[trend.length - 1].t - trend[0].t < TREND_MIN_SPAN_MS) return;
        let minRtt = Infinity;
        for (const p of trend) minRtt = Math.min(minRtt, p.rtt);
        let pts = trend.filter(p => p.rtt <= minRtt + 3);
        if (pts.length < 8) pts = trend;
        let st = 0;
        let sa = 0;
        for (const p of pts) {
            st += p.t;
            sa += p.a;
        }
        const mt = st / pts.length;
        const ma = sa / pts.length;
        let num = 0;
        let den = 0;
        for (const p of pts) {
            num += (p.t - mt) * (p.a - ma);
            den += (p.t - mt) * (p.t - mt);
        }
        if (den > 0 && pts[pts.length - 1].t - pts[0].t >= TREND_MIN_SPAN_MS / 2) {
            this.drift = clamp(num / den, -MAX_DRIFT, MAX_DRIFT);
        }
    }

    // ---------------------------------------------------------------- audio in

    resetInput() {
        this.inBuf = new Int16Array(0); // interleaved frames not yet sent
        this.inMarks = [];              // { frame, playAt } where each chunk starts in inBuf
        this.inPos = 0;                 // fractional read position in frames
        this.lastSeq = null;
        this.lastEpoch = null;
    }

    onChunk(chunk) {
        if (chunk.epoch !== this.lastEpoch && this.m.hub.settings.rate !== this.rate) {
            // Capture restarted at a new rate: the WAV header no longer fits.
            this.rate = this.m.hub.settings.rate;
            if (this.res) this.fail('The sample rate changed.');
        }
        const pcm = new Int16Array(chunk.pcm.buffer.slice(chunk.pcm.byteOffset, chunk.pcm.byteOffset + chunk.pcm.length));
        const contiguous = chunk.epoch === this.lastEpoch && chunk.seq === this.lastSeq + 1;
        this.lastSeq = chunk.seq;
        this.lastEpoch = chunk.epoch;
        if (!contiguous) {
            // A gap: start over from this chunk; if the speaker is locked, the error check
            // below sees the jump and skips or pads to match.
            this.inBuf = pcm;
            this.inMarks = [{ frame: 0, playAt: chunk.playAt }];
            this.inPos = 0;
        } else {
            const frames = this.inBuf.length / 2;
            const joined = new Int16Array(this.inBuf.length + pcm.length);
            joined.set(this.inBuf);
            joined.set(pcm, this.inBuf.length);
            this.inBuf = joined;
            this.inMarks.push({ frame: frames, playAt: chunk.playAt });
        }
        if (!this.res) this.dropInputBefore(this.inFrames() - HELD_INPUT_S * this.rate);
        this.pump();
    }

    inFrames() {
        return this.inBuf.length / 2;
    }

    // Server time at which input frame position `pos` is due.
    timeAt(pos) {
        const marks = this.inMarks;
        let i = marks.length - 1;
        while (i > 0 && marks[i].frame > pos) i--;
        return marks[i].playAt + (pos - marks[i].frame) * 1000 / this.rate;
    }

    dropInputBefore(frame) {
        const drop = Math.min(Math.floor(frame), this.inFrames());
        if (drop <= 0) return;
        const t = this.timeAt(drop);
        this.inBuf = this.inBuf.slice(drop * 2);
        this.inMarks = this.inMarks.filter(m => m.frame > drop).map(m => ({ frame: m.frame - drop, playAt: m.playAt }));
        this.inMarks.unshift({ frame: 0, playAt: t });
        this.inPos = Math.max(0, this.inPos - drop);
    }

    // ---------------------------------------------------------------- audio out

    attachStream(req, res) {
        if (req.method === 'HEAD') {
            res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-cache, no-store' });
            res.end();
            return;
        }
        this.m.log(`📡 ${this.device.name} opened the stream${req.headers.range ? ` (range ${req.headers.range})` : ''}.`);
        if (this.res) this.res.end();
        this.res = res;
        this.written = 0;
        this.resetClock(); // stream time starts over at 0
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-cache, no-store' });
        if (res.socket) res.socket.setNoDelay(true);
        res.write(wavHeader(this.rate));
        res.on('close', () => {
            if (this.res === res) this.res = null;
        });
        // Begin with audio that is still ahead of its play time; the rest is stale.
        const soon = now() + 100;
        let pos = 0;
        const frames = this.inFrames();
        while (pos < frames && this.timeAt(pos) < soon) pos += 256;
        this.inPos = Math.min(pos, frames);
        this.pump();
    }

    // Send all input that is ready, steering it so it comes out on time.
    pump() {
        const res = this.res;
        if (!res) return;
        if (this.playerState === 'PAUSED') {
            this.dropInputBefore(this.inFrames()); // the speaker is not listening
            return;
        }
        const msPerFrame = 1000 / this.rate;
        let ratio = 1;
        if (this.locked) {
            // Match the speaker's clock speed first (a fast speaker needs input read slower).
            if (Math.abs(this.drift) > 5e-6) ratio = 1 + this.drift;
            // When the next frame we write will be heard, and when its audio is due.
            const heard = this.offsetAt(now()) + this.written * msPerFrame + this.trimMs;
            const err = heard - this.timeAt(this.inPos);
            if (Math.abs(err) > HARD_RESYNC_MS) {
                this.resyncs++;
                if (err > 0) {
                    this.inPos += err / msPerFrame;     // it would be late: skip ahead
                } else {
                    const pad = Math.round(-err / msPerFrame); // early: fill with silence
                    res.write(Buffer.alloc(pad * BYTES_PER_FRAME));
                    this.written += pad;
                }
                this.m.log(`📡 ${this.device.name}: ${err > 0 ? 'skipped' : 'padded'} ${Math.abs(err).toFixed(0)} ms to line up.`);
                this.freshErr = true;
                this.errSmooth = 0;
            } else {
                this.errSmooth = this.freshErr ? err : this.errSmooth + (err - this.errSmooth) * 0.2;
                this.freshErr = false;
                if (Math.abs(this.errSmooth) > DEADBAND_MS) {
                    ratio += clamp(this.errSmooth / 1000 / CORR_TIME_S, -MAX_CORR, MAX_CORR);
                }
            }
        }

        const out = this.render(ratio);
        if (out && this.m.clickTest) this.fillClicks(out);
        if (out) {
            res.write(Buffer.from(out.buffer, out.byteOffset, out.byteLength));
            this.written += out.length / 2;
        }
        if (this.inPos > this.rate) this.dropInputBefore(this.inPos - 4);
        if (res.writableLength > MAX_UNSENT_S * this.rate * BYTES_PER_FRAME) {
            this.fail('The speaker stopped reading the stream.');
        }
        if (this.state === 'playing' || this.state === 'locking') this.describe();
    }

    // Click test: replace the audio with a tick on every whole second of server time,
    // the same ticks Synced Mode plays, so a speaker can be trimmed against a phone.
    fillClicks(out) {
        const msPerFrame = 1000 / this.rate;
        const base = this.locked ? this.offsetAt(now()) + this.trimMs : 0;
        for (let j = 0; j < out.length / 2; j++) {
            let v = 0;
            if (this.locked) {
                const heard = base + (this.written + j) * msPerFrame;
                const d = ((heard % 1000) + 1000) % 1000;
                if (d < 15) v = Math.round(26214 * Math.sin(2 * Math.PI * 1.8 * d) * Math.exp(-d / 3));
            }
            out[j * 2] = v;
            out[j * 2 + 1] = v;
        }
    }

    // Read input at `ratio` input frames per output frame. Ratio 1 on a whole-frame
    // position copies samples untouched; otherwise 4-point Hermite interpolation.
    render(ratio) {
        const src = this.inBuf;
        const frames = this.inFrames();
        if (ratio === 1) {
            const start = Math.round(this.inPos);
            if (start >= frames) return null;
            this.inPos = frames;
            return src.slice(start * 2, frames * 2);
        }
        let pos = this.inPos;
        const count = Math.floor((frames - 3 - pos) / ratio);
        if (count <= 0) return null;
        const out = new Int16Array(count * 2);
        for (let j = 0; j < count; j++, pos += ratio) {
            const i = Math.floor(pos);
            const f = pos - i;
            for (let c = 0; c < 2; c++) {
                const y0 = src[Math.max(i - 1, 0) * 2 + c];
                const y1 = src[i * 2 + c];
                const y2 = src[(i + 1) * 2 + c];
                const y3 = src[(i + 2) * 2 + c];
                const c1 = 0.5 * (y2 - y0);
                const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
                const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
                const v = ((c3 * f + c2) * f + c1) * f + y1;
                out[j * 2 + c] = v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v);
            }
        }
        this.inPos = pos;
        return out;
    }

    // ---------------------------------------------------------------- controls

    setTrim(ms) {
        this.trimMs = ms;
    }

    setVolume(level) {
        if (!this.channel) return false;
        this.channel.send('receiver-0', P.NS_RECEIVER, { type: 'SET_VOLUME', volume: { level: clamp(level, 0, 1) } });
        this.volume = clamp(level, 0, 1);
        return true;
    }

    info() {
        return {
            state: this.state,
            message: this.message,
            errMs: this.locked ? Math.round(this.errSmooth * 10) / 10 : null,
            rttMs: this.rttMs === null ? null : Math.round(this.rttMs),
            driftPpm: this.locked ? Math.round(this.drift * 1e6) : null,
            resyncs: this.resyncs,
            volume: this.volume,
        };
    }
}

class CastManager {
    constructor({ hub, loadConfig, saveConfig, log }) {
        this.hub = hub;
        this.loadConfig = loadConfig;
        this.saveConfig = saveConfig;
        this.log = log;
        this.devices = [];
        this.lastScan = 0;
        this.scanning = null;
        this.outputs = new Map(); // device id -> CastOutput
        this.server = null;
        this.clickTest = false;
    }

    get port() {
        return this.server.address().port;
    }

    attach(app, server) {
        this.server = server;
        const ok = (res, extra) => res.json(Object.assign({ ok: true }, extra));
        const bad = (res, message) => res.status(400).json({ ok: false, message });

        app.get('/cast/devices', (req, res) => {
            if (!this.scanning && Date.now() - this.lastScan > SCAN_MAX_AGE_MS) this.scan();
            res.json(this.snapshot());
        });
        app.post('/cast/scan', async (req, res) => {
            await this.scan();
            res.json(this.snapshot());
        });
        app.post('/cast/play', (req, res) => {
            const device = this.devices.find(d => d.id === req.body.id);
            if (!device) return bad(res, 'That speaker is no longer on the network.');
            const out = this.play(device);
            if (out.state === 'error') return bad(res, out.message);
            ok(res);
        });
        app.post('/cast/stop', (req, res) => {
            const out = this.outputs.get(req.body.id);
            if (out) this.release(out, 'Stopped.');
            ok(res);
        });
        app.post('/cast/trim', (req, res) => {
            const ms = Number(req.body.ms);
            if (!req.body.id || !Number.isFinite(ms)) return bad(res, 'Expected id and ms.');
            this.setTrim(req.body.id, clamp(Math.round(ms), -2000, 2000));
            ok(res, { trimMs: this.trimFor(req.body.id) });
        });
        app.post('/cast/volume', (req, res) => {
            const out = this.outputs.get(req.body.id);
            const level = Number(req.body.level);
            if (!out || !Number.isFinite(level) || !out.setVolume(level)) return bad(res, 'That speaker is not playing.');
            ok(res);
        });
        app.post('/cast/clicks', (req, res) => {
            this.clickTest = req.body.on === '1' || req.body.on === 'true';
            ok(res, { clickTest: this.clickTest });
        });
        app.get('/cast/stream/:file', (req, res) => {
            const token = req.params.file.replace(/\.wav$/, '');
            const out = [...this.outputs.values()].find(o => o.token === token);
            if (!out) return res.status(404).end();
            out.attachStream(req, res);
        });
    }

    scan() {
        if (this.scanning) return this.scanning;
        this.scanning = P.discover(3000).then(found => {
            const cfg = this.castConfig();
            const manual = (cfg.devices || []).filter(d => d && d.ip).map(d => ({
                id: `manual:${d.ip}:${d.port || 8009}`,
                name: d.name || d.ip,
                model: 'added in config.json',
                ip: d.ip,
                port: Number(d.port) || 8009,
                group: false,
            }));
            const list = found.concat(manual.filter(m => !found.some(f => f.ip === m.ip && f.port === m.port)));
            // Keep playing speakers listed even if they missed this scan.
            for (const out of this.outputs.values()) {
                if (!list.some(d => d.id === out.device.id)) list.push(out.device);
            }
            list.sort((a, b) => a.name.localeCompare(b.name));
            this.devices = list;
            this.lastScan = Date.now();
        }).finally(() => {
            this.scanning = null;
        });
        return this.scanning;
    }

    snapshot() {
        return {
            scanning: !!this.scanning,
            clickTest: this.clickTest,
            devices: this.devices.map(d => {
                const out = this.outputs.get(d.id);
                return Object.assign({
                    id: d.id,
                    name: d.name,
                    model: d.model,
                    group: d.group,
                    playing: !!out,
                    trimMs: this.trimFor(d.id),
                }, out ? out.info() : {});
            }),
        };
    }

    play(device) {
        let out = this.outputs.get(device.id);
        if (out) {
            if (out.state === 'retrying') out.retryNow(); // pressing Play again means try now
            return out;
        }
        out = new CastOutput(this, device);
        if (!out.start()) return out;
        this.outputs.set(device.id, out);
        return out;
    }

    release(out, message) {
        if (this.outputs.get(out.device.id) !== out) return;
        this.outputs.delete(out.device.id);
        out.stop(message);
        this.log(`📡 Stopped casting to ${out.device.name}`);
    }

    stopAll() {
        for (const out of [...this.outputs.values()]) this.release(out, 'Server stopped.');
    }

    castConfig() {
        try {
            return this.loadConfig().cast || {};
        } catch (e) {
            return {};
        }
    }

    trimFor(id) {
        const trims = this.castConfig().trims || {};
        return Number(trims[id]) || 0;
    }

    setTrim(id, ms) {
        const config = this.loadConfig();
        config.cast = config.cast || {};
        config.cast.trims = config.cast.trims || {};
        if (ms) config.cast.trims[id] = ms;
        else delete config.cast.trims[id];
        this.saveConfig(config);
        const out = this.outputs.get(id);
        if (out) out.setTrim(ms);
    }
}

module.exports = { CastManager };
