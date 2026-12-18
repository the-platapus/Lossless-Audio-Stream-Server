'use strict';
// Status chimes: short two-note bells mixed into the shared stream, so every listener
// (browsers in Synced Mode and Cast speakers) hears when an AirPlay sender connects or leaves.

const CHIMES = {
    connected: [[784, 0], [1175, 0.11]],     // G5 then D6, rising
    disconnected: [[1175, 0], [784, 0.11]],  // D6 then G5, falling
};
const LENGTH_S = 0.8;

function chimeSettings(config) {
    const c = config.chimes || {};
    const v = Number(c.volume);
    return {
        enabled: c.enabled !== false,
        volume: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.25,
    };
}

// Mono samples (-1..1) for chime `name` at `rate`, peaking at `volume`.
function renderChime(name, rate, volume) {
    const notes = CHIMES[name];
    if (!notes) return null;
    const len = Math.round(rate * LENGTH_S);
    const out = new Float32Array(len);
    for (const [f, start] of notes) {
        const s0 = Math.round(start * rate);
        for (let i = s0; i < len; i++) {
            const t = (i - s0) / rate;
            const env = Math.min(1, t / 0.004) * Math.exp(-t / 0.16);
            const w = 2 * Math.PI * f * t;
            out[i] += env * (Math.sin(w) + 0.25 * Math.exp(-t / 0.05) * Math.sin(2 * w) + 0.08 * Math.sin(3 * w));
        }
    }
    let peak = 0;
    for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(out[i]));
    const fade = Math.round(rate * 0.02);
    for (let i = 0; i < len; i++) {
        out[i] *= volume / peak;
        if (i >= len - fade) out[i] *= (len - i) / fade;
    }
    return out;
}

// Add the part of `chime` (starting at stream frame `at`) that overlaps the s16le stereo
// frames in buf[off..], which start at stream frame `start`. Returns true once it's all played.
function mixChime(chime, at, buf, off, start, frames) {
    const from = Math.max(start, at);
    const to = Math.min(start + frames, at + chime.length);
    for (let f = from; f < to; f++) {
        const v = Math.round(chime[f - at] * 32767);
        for (let c = 0; c < 2; c++) {
            const o = off + ((f - start) * 2 + c) * 2;
            const s = buf.readInt16LE(o) + v;
            buf.writeInt16LE(s > 32767 ? 32767 : s < -32768 ? -32768 : s, o);
        }
    }
    return at + chime.length <= start + frames;
}

module.exports = { chimeSettings, renderChime, mixChime };
