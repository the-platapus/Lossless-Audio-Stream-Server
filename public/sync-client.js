/* Synced player. Written for old browsers first: iOS 6 Safari (iPod touch 4G),
   old Android Chrome, and anything newer. ES5 only: no let/const, arrow functions,
   classes, promises, fetch or typed-array fill/slice.

   How it works:
   - The server stamps every PCM chunk with the time (server clock) it should be heard.
   - Pings work out the offset between our clock and the server's, NTP style,
     trusting the fastest round trips.
   - A second mapping ties our clock to the audio hardware's clock.
   - Chunks are scheduled back to back as Web Audio buffers, about a second ahead,
     so playback survives the JavaScript pauses old iOS takes while you scroll.
   - Drift is corrected by resampling up to 0.1% faster or slower (inaudible).
     When no correction is needed and the rates match, samples pass through untouched. */
(function () {
    'use strict';

    var AC = window.AudioContext || window.webkitAudioContext;
    var supported = !!(AC && window.WebSocket && window.Float64Array && window.Int16Array);

    var LOOKAHEAD = 1.0;      // seconds scheduled ahead of the playhead
    var START_MARGIN = 0.1;   // never start closer to the playhead than this
    var HARD_RESYNC = 0.06;   // errors past this restart playback instead of nudging it
    var DEADBAND = 0.001;     // errors under 1 ms are left alone
    var CORR_TIME = 3;        // seconds over which an error is worked off
    var MAX_CORR = 0.001;     // at most 0.1% faster or slower
    var PING_EVERY = 1000;
    var TICK_EVERY = 40;

    // The server sends everything little-endian. Typed arrays use the CPU's byte order,
    // so a big-endian machine (a PowerPC Mac, say) reads swapped copies instead.
    var LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

    var query = parseQuery(location.search);
    // Debug only: shift (ms) and skew (ppm) this page's clock, or play one channel,
    // to check the sync from a single machine.
    var debugSkew = parseFloat(query.skew) || 0;
    var debugDrift = parseFloat(query.drift) || 0;
    var debugSolo = query.solo === 'L' || query.solo === 'R' ? query.solo : '';
    // Debug only: ignore modern timing APIs and take the same path as an old iPod.
    var debugLegacy = query.legacy === '1';

    var hasPerf = !debugLegacy && !!(window.performance && window.performance.now);
    var rawBase = rawNow();
    function rawNow() { return hasPerf ? window.performance.now() : new Date().getTime(); }
    function toLocal(raw) { return raw + debugSkew + (raw - rawBase) * debugDrift * 1e-6; }
    function localNow() { return toLocal(rawNow()); }

    var ctx = null, streamGain = null, useOutTs = false, broken = false;
    var srcRate = 44100;
    var trimMs = loadTrim();

    // ------------------------------------------------------------ server clock

    var clock = {
        samples: [], offset: null, rtt: null,
        reset: function () { this.samples = []; this.offset = null; this.rtt = null; },
        add: function (t1, server, t4) {
            var rtt = t4 - t1, i, s, best = null, bestCost = Infinity;
            if (!(rtt >= 0) || rtt > 3000) return;
            this.samples.push({ rtt: rtt, off: server - (t1 + t4) / 2, at: t4 });
            if (this.samples.length > 30) this.samples.shift();
            // Fast round trips sat in no queue, so their midpoint is the most honest.
            // A small age penalty (0.1 ms per second) keeps old samples from going stale.
            for (i = 0; i < this.samples.length; i++) {
                s = this.samples[i];
                var cost = s.rtt + (t4 - s.at) * 0.0001;
                if (cost < bestCost) { bestCost = cost; best = s; }
            }
            if (this.offset === null || Math.abs(best.off - this.offset) > 50) this.offset = best.off;
            else this.offset += (best.off - this.offset) * 0.3;
            this.rtt = best.rtt;
        }
    };

    // ------------------------------------------------------------ audio clock
    // k = (local seconds) - (context time being heard right now)

    var audioMap = {
        win: [], k: null, lastL: null, lastA: null, firstL: null, firstA: null, method: '',
        reset: function () {
            this.win = []; this.k = null; this.lastL = null; this.lastA = null;
            this.firstL = null; this.firstA = null;
        },
        sample: function () {
            var L = localNow(), A = ctx.currentTime, k, i;
            if (useOutTs) {
                var ts = ctx.getOutputTimestamp();
                if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
                    // Pairs a context time with when it reaches the speaker: output latency included.
                    k = toLocal(ts.performanceTime) / 1000 - ts.contextTime;
                    this.k = this.k === null ? k : this.k + (k - this.k) * 0.03; // readings jitter ~1 ms
                    this.method = 'measured by browser';
                    return;
                }
            }
            if (!(A > 0)) return;
            if (this.lastL !== null) {
                // Our clock and the audio clock moved by different amounts: the system clock
                // was changed or the audio was suspended. Start the estimates over.
                var dL = L - this.lastL, dA = (A - this.lastA) * 1000;
                if (Math.abs(dL - dA) > 250) { clockJump(); return; }
            }
            this.lastL = L; this.lastA = A;
            if (this.firstL === null) { this.firstL = L; this.firstA = A; }
            else if (L - this.firstL > 8000 && !broken) checkRate((A - this.firstA) * 1000 / (L - this.firstL));

            // currentTime moves in steps and never runs ahead, so the smallest k in a
            // short window is the closest to the truth.
            this.win.push({ L: L, k: L / 1000 - A });
            while (this.win.length > 1 && L - this.win[0].L > 3000) this.win.shift();
            var m = Infinity;
            for (i = 0; i < this.win.length; i++) if (this.win[i].k < m) m = this.win[i].k;
            var lat = debugLegacy ? 0 : (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
            m += lat;
            this.method = lat ? 'reported by browser' : 'trim only';
            this.k = this.k === null ? m : this.k + (m - this.k) * 0.1;
        }
    };

    function clockJump() {
        clock.reset();
        audioMap.reset();
        resync('clock jump');
        sendPing(true);
    }

    // Old iOS sometimes runs the audio clock at the wrong sample rate (44.1 vs 48 kHz).
    function checkRate(ratio) {
        if (Math.abs(ratio - 1) > 0.01) {
            broken = true;
            resync('audio clock');
            setStatus('Audio clock runs at the wrong speed (an old iOS bug). Close other audio apps and reload this page.');
        }
    }

    // Context time at which something stamped with server time serverMs should be heard.
    function ctxTimeFor(serverMs) {
        return (serverMs - clock.offset) / 1000 - audioMap.k - trimMs / 1000;
    }

    // ------------------------------------------------------------ resampler
    // Stateful 4-point Hermite resampler over absolute sample positions, so chunk
    // boundaries are seamless. Ratio 1 is a straight copy.

    function Resampler() { this.reset(0); }
    Resampler.prototype.reset = function (startAbs) {
        this.L = new Float32Array(0);
        this.R = new Float32Array(0);
        this.base = startAbs;   // absolute index of L[0]
        this.pos = startAbs;    // absolute read position (fractional)
    };
    Resampler.prototype.process = function (pcm, startAbs, ratio) {
        var n = pcm.length >> 1, i, j;
        if (startAbs !== this.base + this.L.length) this.reset(startAbs);
        var keepFrom = Math.max(this.base, Math.floor(this.pos) - 1);
        var keepOff = keepFrom - this.base;
        var keepLen = Math.max(0, this.L.length - keepOff);
        var len = keepLen + n;
        var L = new Float32Array(len), R = new Float32Array(len);
        if (keepLen) { L.set(this.L.subarray(keepOff)); R.set(this.R.subarray(keepOff)); }
        for (i = 0, j = keepLen; i < n; i++, j++) {
            L[j] = pcm[2 * i] / 32768;
            R[j] = pcm[2 * i + 1] / 32768;
        }
        this.L = L; this.R = R; this.base = keepFrom;

        var p = this.pos - keepFrom, count = 0;
        if (ratio === 1) p = Math.round(p);
        var cap = Math.max(0, Math.ceil((len - p) / ratio) + 2);
        var oL = new Float32Array(cap), oR = new Float32Array(cap);
        if (ratio === 1) {
            count = Math.max(0, len - p);
            if (count) { oL.set(L.subarray(p, len)); oR.set(R.subarray(p, len)); p = len; }
        } else {
            while (count < cap) {
                var idx = Math.floor(p);
                if (idx + 2 >= len) break;
                var f = p - idx, im1 = idx > 0 ? idx - 1 : 0;
                oL[count] = hermite(L[im1], L[idx], L[idx + 1], L[idx + 2], f);
                oR[count] = hermite(R[im1], R[idx], R[idx + 1], R[idx + 2], f);
                count++;
                p += ratio;
            }
        }
        this.pos = keepFrom + p;
        return { L: oL, R: oR, n: count };
    };
    function hermite(xm1, x0, x1, x2, t) {
        var c1 = 0.5 * (x1 - xm1);
        var c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
        var c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
        return ((c3 * t + c2) * t + c1) * t + x0;
    }

    // ------------------------------------------------------------ playback

    var rs = new Resampler();
    var queue = [], lastSeq = -1, epoch = -1;
    var started = false, nextFrame = 0, sources = [], errSmooth = 0, freshStart = true;
    var stats = { err: 0, corr: 0, resyncs: 0, lastResync: '', late: 0, chunks: 0 };

    function startSource(node, when) { if (node.start) node.start(when); else node.noteOn(when); }
    function stopSource(node) { try { if (node.stop) node.stop(0); else node.noteOff(0); } catch (e) { } }

    function resync(reason) {
        started = false;
        for (var i = 0; i < sources.length; i++) stopSource(sources[i].node);
        sources = [];
        if (reason) { stats.resyncs++; stats.lastResync = reason; }
    }

    function onChunk(buf) {
        var playAt = readLE(buf, 0, Float64Array, 8, 1, LITTLE)[0];
        var seq = readLE(buf, 8, Uint32Array, 4, 1, LITTLE)[0];
        var head = readLE(buf, 12, Uint16Array, 2, 2, LITTLE);
        var n = head[1];
        if (head[0] !== epoch) {
            queue = [];
            resync(epoch === -1 ? '' : 'stream restarted');
            epoch = head[0];
        } else if (seq !== lastSeq + 1) {
            queue = [];
            resync('missed audio');
        }
        lastSeq = seq;
        stats.chunks++;
        queue.push({ seq: seq, playAt: playAt, pcm: readLE(buf, 16, Int16Array, 2, n * 2, LITTLE), n: n });
        tick();
    }

    function tick() {
        if (!ctx || broken) return;
        audioMap.sample();
        if (clock.offset === null || audioMap.k === null) return;
        var now = ctx.currentTime, rate = ctx.sampleRate;
        if (started && nextFrame / rate < now) resync('ran dry');
        while (sources.length && sources[0].end < now) sources.shift();
        var horizon = now + LOOKAHEAD;
        while (queue.length) {
            var ch = queue[0];
            if (!started) {
                var c0 = ctxTimeFor(ch.playAt);
                if (c0 < now + START_MARGIN) { queue.shift(); stats.late++; continue; }
                if (c0 > horizon) break;
                rs.reset(ch.seq * ch.n);
                nextFrame = Math.round(c0 * rate);
                started = true;
                freshStart = true;
            }
            if (nextFrame / rate > horizon) break;
            queue.shift();
            if (!scheduleChunk(ch)) queue.unshift(ch); // restarted: retry it as a fresh start
        }
        if (clickOn) scheduleClicks(horizon);
    }

    function scheduleChunk(ch) {
        var rate = ctx.sampleRate;
        var startAbs = ch.seq * ch.n;
        // When should the sample at the resampler's read position be heard?
        var target = ctxTimeFor(ch.playAt + (rs.pos - startAbs) / srcRate * 1000);
        var err = nextFrame / rate - target; // > 0: we are behind
        if (Math.abs(err) > HARD_RESYNC) { resync(err > 0 ? 'fell behind' : 'ran ahead'); return false; }
        // Steer on a smoothed error so clock-reading jitter doesn't wobble the speed.
        errSmooth = freshStart ? err : errSmooth + (err - errSmooth) * 0.2;
        freshStart = false;
        var corr = Math.abs(errSmooth) > DEADBAND ? clamp(errSmooth / CORR_TIME, -MAX_CORR, MAX_CORR) : 0;
        stats.err = errSmooth; stats.corr = corr;

        var out = rs.process(ch.pcm, startAbs, srcRate / rate * (1 + corr));
        if (!out.n) return true;
        var buffer = ctx.createBuffer(2, out.n, rate);
        if (debugSolo !== 'R') buffer.getChannelData(0).set(out.L.subarray(0, out.n));
        if (debugSolo !== 'L') buffer.getChannelData(1).set(out.R.subarray(0, out.n));
        var node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(streamGain);
        var when = nextFrame / rate;
        startSource(node, when);
        sources.push({ node: node, end: when + out.n / rate });
        nextFrame += out.n;
        return true;
    }

    // ------------------------------------------------------------ click test
    // A tick on every whole second of server time, on every device at once.

    var clickOn = false, clickBuf = null, lastClickAt = 0;

    function makeClick() {
        var rate = ctx.sampleRate, n = Math.round(rate * 0.015);
        var b = ctx.createBuffer(1, n, rate), d = b.getChannelData(0);
        for (var i = 0; i < n; i++) d[i] = 0.8 * Math.sin(2 * Math.PI * 1800 * i / rate) * Math.exp(-i / (rate * 0.003));
        return b;
    }

    function scheduleClicks(horizon) {
        var serverNow = localNow() + clock.offset;
        var t = Math.max(lastClickAt + 1000, Math.ceil(serverNow / 1000) * 1000);
        for (; ; t += 1000) {
            var c = ctxTimeFor(t);
            if (c > horizon) break;
            if (c > ctx.currentTime + 0.02) {
                var node = ctx.createBufferSource();
                node.buffer = clickBuf;
                node.connect(ctx.destination);
                startSource(node, c);
            }
            lastClickAt = t;
        }
    }

    // ------------------------------------------------------------ connection

    var ws = null, pingTimer = null, burst = 0, gotHello = false;

    function connect() {
        var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/sync';
        try { ws = new WebSocket(url); } catch (e) { setStatus('Could not connect.'); return; }
        ws.binaryType = 'arraybuffer';
        ws.onopen = function () {
            clock.reset();
            sendPing(true);
        };
        ws.onmessage = function (ev) {
            var t4 = localNow();
            if (typeof ev.data !== 'string') { onChunk(ev.data); return; }
            if (ev.data.charAt(0) === 'o') {
                var parts = ev.data.substring(1).split(' ');
                clock.add(parseFloat(parts[0]), parseFloat(parts[1]), t4);
                return;
            }
            var msg;
            try { msg = JSON.parse(ev.data); } catch (e) { return; }
            if (msg.type === 'hello') { srcRate = msg.rate; gotHello = true; }
            else if (msg.type === 'error') setStatus(msg.message);
        };
        ws.onclose = function () {
            ws = null;
            gotHello = false;
            clearTimeout(pingTimer);
            queue = [];
            epoch = -1;
            lastSeq = -1;
            resync('');
            setStatus('Connection lost, retrying…');
            setTimeout(connect, 2000);
        };
    }

    function sendPing(startBurst) {
        clearTimeout(pingTimer);
        if (startBurst) burst = 10; // a quick burst gets a first estimate within a second or two
        if (!ws || ws.readyState !== 1) return;
        ws.send('p' + localNow().toFixed(3));
        var wait = PING_EVERY;
        if (burst > 0) { burst--; wait = 120; }
        pingTimer = setTimeout(function () { sendPing(false); }, wait);
    }

    // ------------------------------------------------------------ UI

    function $(id) { return document.getElementById(id); }
    function setText(id, text) { var el = $(id); if (el) el.textContent = text; }
    function setStatus(text) { setText('status', text); }

    function start(ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        if (ctx) {
            if (ctx.state && ctx.state !== 'running' && ctx.resume) ctx.resume();
            return;
        }
        ctx = new AC();
        // iOS only lets audio start inside a tap: play one silent frame right now.
        var unlock = ctx.createBufferSource();
        unlock.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
        unlock.connect(ctx.destination);
        startSource(unlock, 0);
        streamGain = ctx.createGain ? ctx.createGain() : ctx.createGainNode();
        streamGain.connect(ctx.destination);
        useOutTs = hasPerf && typeof ctx.getOutputTimestamp === 'function';
        clickBuf = makeClick();
        setText('startBtn', 'Listening');
        setStatus('Connecting…');
        connect();
        setInterval(tick, TICK_EVERY);
        setInterval(updateStats, 500);
    }

    function updateStats() {
        if (broken) return;
        var status;
        if (!ws || !gotHello) status = ws ? 'Connecting…' : 'Connection lost, retrying…';
        else if (clock.offset === null || audioMap.k === null) status = 'Syncing clocks…';
        else if (!started) status = 'Waiting for audio…';
        else status = Math.abs(stats.err) < 0.005 ? 'Playing in sync' : 'Playing, settling…';
        setStatus(status);
        setText('clockStat', clock.rtt === null ? '–' : 'round trip ' + clock.rtt.toFixed(1) + ' ms');
        setText('syncStat', started
            ? (stats.err >= 0 ? '+' : '') + (stats.err * 1000).toFixed(1) + ' ms, speed ' +
              (stats.corr >= 0 ? '+' : '') + (stats.corr * 100).toFixed(3) + '%'
            : '–');
        setText('outStat', ctx.sampleRate + ' Hz, latency ' + (audioMap.method || '–'));
        setText('restartStat', stats.resyncs + (stats.lastResync ? ' (last: ' + stats.lastResync + ')' : ''));
    }

    function loadTrim() {
        try { return parseFloat(window.localStorage.getItem('syncTrimMs')) || 0; } catch (e) { return 0; }
    }
    function setTrim(v) {
        var before = trimMs;
        trimMs = Math.round(v);
        // Big steps realign at once; sliding 10 ms at 0.1% speed would take 10 seconds.
        if (started && Math.abs(trimMs - before) >= 5) resync('');
        try { window.localStorage.setItem('syncTrimMs', String(trimMs)); } catch (e) { } // private mode on old iOS
        setText('trimVal', (trimMs > 0 ? '+' : '') + trimMs + ' ms');
    }

    function toggleClicks(ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        clickOn = !clickOn;
        lastClickAt = 0;
        if (streamGain) streamGain.gain.value = clickOn ? 0 : 1;
        setText('clickBtn', 'Click test: ' + (clickOn ? 'on' : 'off'));
    }

    function onTap(target, fn) {
        var el = typeof target === 'string' ? $(target) : target, last = 0;
        if (!el) return;
        function handler(ev) {
            var t = new Date().getTime();
            if (t - last < 400) { if (ev.preventDefault) ev.preventDefault(); return; } // touchend + click
            last = t;
            fn(ev);
        }
        el.addEventListener('touchend', handler, false);
        el.addEventListener('click', handler, false);
    }

    function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

    // count little-endian values of size bytes at off in ArrayBuffer buf, as a Type.
    // On little-endian CPUs this is a plain view; otherwise each value's bytes are reversed.
    function readLE(buf, off, Type, size, count, little) {
        if (little) return new Type(buf, off, count);
        var src = new Uint8Array(buf, off, size * count), dst = new Uint8Array(size * count);
        for (var i = 0; i < size * count; i += size) {
            for (var b = 0; b < size; b++) dst[i + b] = src[i + size - 1 - b];
        }
        return new Type(dst.buffer);
    }

    function parseQuery(s) {
        var out = {}, parts = (s || '').replace(/^\?/, '').split('&');
        for (var i = 0; i < parts.length; i++) {
            var kv = parts[i].split('=');
            if (kv[0]) out[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
        }
        return out;
    }

    function init() {
        if (!supported) {
            $('player').style.display = 'none';
            $('unsupported').style.display = 'block';
            return;
        }
        setTrim(trimMs);
        onTap('startBtn', start);
        onTap('clickBtn', toggleClicks);
        var steps = document.getElementsByTagName('a');
        for (var i = 0; i < steps.length; i++) {
            (function (a) {
                var step = a.getAttribute('data-trim');
                if (step) onTap(a, function (ev) { if (ev.preventDefault) ev.preventDefault(); setTrim(trimMs + parseFloat(step)); });
            })(steps[i]);
        }
    }

    // For debugging from a desktop console.
    window.syncDebug = function () {
        return {
            started: started, errMs: stats.err * 1000, corr: stats.corr, resyncs: stats.resyncs,
            lastResync: stats.lastResync, late: stats.late, chunks: stats.chunks, queued: queue.length,
            offset: clock.offset, rtt: clock.rtt, k: audioMap.k, method: audioMap.method,
            rate: ctx && ctx.sampleRate, state: ctx && ctx.state, trimMs: trimMs
        };
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, false);
    else init();
})();
