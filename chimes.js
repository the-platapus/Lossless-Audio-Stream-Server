'use strict';
// Status chimes: a soft C major chord, played as a quick arpeggio, mixed into the shared
// stream so every listener (browsers in Synced Mode and Cast speakers) hears when an AirPlay
// sender connects or leaves. Rising for connected, falling for disconnected.

// [frequency Hz, start s]: C4, E4, G4 and back down, each note left ringing into the next.
const CHIMES = {
    connected: [[261.63, 0], [329.63, 0.09], [392.0, 0.18]],
    disconnected: [[392.0, 0], [329.63, 0.09], [261.63, 0.18]],
};
const LENGTH_S = 1.4;

function chimeSettings(config) {
    const c = config.chimes || {};
    const v = Number(c.volume);
    return {
        enabled: c.enabled !== false,
        volume: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5,
    };
}

// Mono samples for chime `name` at `rate`, peaking at exactly 1.
function renderChime(name, rate) {
    const notes = CHIMES[name];
    if (!notes) return null;
    const len = Math.round(rate * LENGTH_S);
    const out = new Float32Array(len);
    for (const [f, start] of notes) {
        const s0 = Math.round(start * rate);
        for (let i = s0; i < len; i++) {
            const t = (i - s0) / rate;
            // Soft attack and a long, bell-like ring. Only whole-number harmonics, and the
            // upper ones fade first, so the chord stays warm rather than bright.
            const env = Math.min(1, t / 0.008) * Math.exp(-t / 0.35);
            const w = 2 * Math.PI * f * t;
            out[i] += env * (Math.sin(w) + 0.3 * Math.exp(-t / 0.12) * Math.sin(2 * w) + 0.08 * Math.exp(-t / 0.06) * Math.sin(3 * w));
        }
    }
    let peak = 0;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(out[i]));
    const fade = Math.round(rate * 0.05);
    for (let i = 0; i < len; i++) {
        out[i] /= peak;
        if (i >= len - fade) out[i] *= (len - i) / fade;
    }
    return out;
}

// Add the part of `chime` (starting at stream frame `at`, scaled by `gain`) that overlaps the
// s16le stereo frames in buf[off..], which start at stream frame `start`. Returns true once
// it's all played.
function mixChime(chime, at, gain, buf, off, start, frames) {
    const from = Math.max(start, at);
    const to = Math.min(start + frames, at + chime.length);
    for (let f = from; f < to; f++) {
        const v = Math.round(chime[f - at] * gain * 32767);
        for (let c = 0; c < 2; c++) {
            const o = off + ((f - start) * 2 + c) * 2;
            const s = buf.readInt16LE(o) + v;
            buf.writeInt16LE(s > 32767 ? 32767 : s < -32768 ? -32768 : s, o);
        }
    }
    return at + chime.length <= start + frames;
}

module.exports = { chimeSettings, renderChime, mixChime };
