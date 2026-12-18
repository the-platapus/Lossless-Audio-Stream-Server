'use strict';
// Apple Lossless (ALAC) decoder for 16-bit audio, the format AirPlay senders use.
// A straight port of the decoding half of Apple's open-source ALAC reference
// (ALACDecoder, ag_dec, dp_dec, matrix_dec), so its output is bit-exact.

const ID_SCE = 0, ID_CPE = 1, ID_CCE = 2, ID_LFE = 3, ID_DSE = 4, ID_PCE = 5, ID_FIL = 6, ID_END = 7;

const QBSHIFT = 9;
const QB = 1 << QBSHIFT;
const MMULSHIFT = 2;
const MDENSHIFT = QBSHIFT - MMULSHIFT - 1;
const MOFF = 1 << (MDENSHIFT - 2);
const BITOFF = 24;
const N_MAX_MEAN_CLAMP = 0xffff;
const N_MEAN_CLAMP_VAL = 0xffff;
const MAX_PREFIX_16 = 9;
const MAX_PREFIX_32 = 9;
const MAX_DATATYPE_BITS_16 = 16;

// Big-endian 32-bit word at byte i; the buffer carries zero padding so reads past the end are safe.
function word(buf, i) {
    return ((buf[i] << 24) | (buf[i + 1] << 16) | (buf[i + 2] << 8) | buf[i + 3]) >>> 0;
}

// n bits (1..32) starting at bit position pos.
function bitsAt(buf, pos, n) {
    const byte = pos >>> 3;
    const off = pos & 7;
    const hi = (word(buf, byte) << off) >>> 0;
    if (n + off <= 32) return n === 32 ? hi : hi >>> (32 - n);
    return ((hi >>> (32 - n)) | (buf[byte + 4] >>> (8 - (n + off - 32)))) >>> 0;
}

// Value of a prefix-coded number, also used for runs of zeros (ag_dec dyn_get).
function dynGet(buf, st, m, k) {
    let pos = st.pos;
    const stream = (word(buf, pos >>> 3) << (pos & 7)) >>> 0;
    let pre = Math.clz32(~stream >>> 0);
    let result;
    if (pre >= MAX_PREFIX_16) {
        pos += MAX_PREFIX_16;
        result = bitsAt(buf, pos, MAX_DATATYPE_BITS_16);
        pos += MAX_DATATYPE_BITS_16;
    } else {
        pos += pre + 1;
        const v = bitsAt(buf, pos, k);
        pos += k;
        result = pre * m + v - 1;
        if (v < 2) {
            result -= v - 1;
            pos -= 1;
        }
    }
    st.pos = pos;
    return result;
}

// ag_dec dyn_get_32bit: escape is 9 ones followed by maxBits raw bits.
function dynGet32(buf, st, m, k, maxBits) {
    let pos = st.pos;
    const stream = (word(buf, pos >>> 3) << (pos & 7)) >>> 0;
    let result = Math.clz32(~stream >>> 0);
    if (result >= MAX_PREFIX_32) {
        result = bitsAt(buf, pos + MAX_PREFIX_32, maxBits);
        pos += MAX_PREFIX_32 + maxBits;
    } else {
        pos += result + 1;
        if (k !== 1) {
            const v = bitsAt(buf, pos, k);
            pos += k - 1;
            result *= m;
            if (v >= 2) {
                result += v - 1;
                pos += 1;
            }
        }
    }
    st.pos = pos;
    return result;
}

// Adaptive Golomb-Rice decode of numSamples residuals into pc (ag_dec dyn_decomp).
function dynDecomp(buf, st, pc, numSamples, maxSize, mb0, pb, kb, maxPos) {
    const wb = (1 << kb) - 1;
    let mb = mb0;
    let zmode = 0;
    let c = 0;
    while (c < numSamples) {
        if (st.pos >= maxPos) throw new Error('ALAC frame ran out of data');
        let k = 31 - Math.clz32((mb >>> QBSHIFT) + 3);
        if (k > kb) k = kb;
        const m = (1 << k) - 1;
        const n = dynGet32(buf, st, m, k, maxSize);
        const nd = n + zmode;
        pc[c++] = (nd & 1) ? -((nd + 1) >>> 1) : ((nd + 1) >>> 1);
        mb = pb * (n + zmode) + mb - Math.floor((pb * mb) / QB);
        if (n > N_MAX_MEAN_CLAMP) mb = N_MEAN_CLAMP_VAL;
        zmode = 0;
        if (mb * (1 << MMULSHIFT) < QB && c < numSamples) {
            zmode = 1;
            const kz = Math.clz32(mb) - BITOFF + ((mb + MOFF) >> MDENSHIFT);
            const mz = ((1 << kz) - 1) & wb;
            const run = dynGet(buf, st, mz, kz);
            if (c + run > numSamples) throw new Error('ALAC zero run too long');
            for (let j = 0; j < run; j++) pc[c++] = 0;
            if (run >= 65535) zmode = 0;
            mb = 0;
        }
    }
}

const signOf = v => (v > 0 ? 1 : v < 0 ? -1 : 0);

// Inverse adaptive linear predictor (dp_dec unpc_block). coefs is changed in place.
function unpcBlock(pc, out, num, coefs, numActive, chanBits, denShift) {
    const chanShift = 32 - chanBits;
    const denHalf = denShift > 0 ? 1 << (denShift - 1) : 0;
    out[0] = pc[0];
    if (numActive === 0) {
        if (pc !== out) for (let j = 1; j < num; j++) out[j] = pc[j];
        return;
    }
    if (numActive === 31) {
        let prev = out[0];
        for (let j = 1; j < num; j++) {
            prev = ((pc[j] + prev) << chanShift) >> chanShift;
            out[j] = prev;
        }
        return;
    }
    for (let j = 1; j <= numActive && j < num; j++) {
        out[j] = ((pc[j] + out[j - 1]) << chanShift) >> chanShift;
    }
    const lim = numActive + 1;
    for (let j = lim; j < num; j++) {
        const top = out[j - lim];
        let sum = 0;
        for (let k = 0; k < numActive; k++) {
            sum = (sum + Math.imul(coefs[k], out[j - 1 - k] - top)) | 0;
        }
        let del = pc[j];
        let del0 = del;
        const sg = signOf(del);
        del = (del + top + ((sum + denHalf) >> denShift)) | 0;
        out[j] = (del << chanShift) >> chanShift;
        if (sg > 0) {
            for (let k = numActive - 1; k >= 0; k--) {
                const dd = top - out[j - 1 - k];
                const sgn = signOf(dd);
                coefs[k] = ((coefs[k] - sgn) << 16) >> 16;
                del0 -= (numActive - k) * ((sgn * dd) >> denShift);
                if (del0 <= 0) break;
            }
        } else if (sg < 0) {
            for (let k = numActive - 1; k >= 0; k--) {
                const dd = top - out[j - 1 - k];
                const sgn = signOf(dd);
                coefs[k] = ((coefs[k] + sgn) << 16) >> 16;
                del0 -= (numActive - k) * ((-sgn * dd) >> denShift);
                if (del0 >= 0) break;
            }
        }
    }
}

class BitReader {
    constructor(buf) {
        // 8 bytes of zero padding so word() never reads past the end.
        this.buf = Buffer.alloc(buf.length + 8);
        buf.copy(this.buf);
        this.pos = 0;
        this.end = buf.length * 8;
    }
    read(n) {
        if (n === 0) return 0;
        const v = bitsAt(this.buf, this.pos, n);
        this.pos += n;
        return v;
    }
    skip(n) { this.pos += n; }
    align() { this.pos = (this.pos + 7) & ~7; }
}

class AlacDecoder {
    // config: { frameLength, bitDepth, pb, mb, kb, numChannels, maxRun, sampleRate }
    constructor(config) {
        this.config = config;
        if (config.bitDepth !== 16) throw new Error(`Only 16-bit ALAC is supported, not ${config.bitDepth}-bit`);
        const n = config.frameLength;
        this.predictor = new Int32Array(n);
        this.mixU = new Int32Array(n);
        this.mixV = new Int32Array(n);
    }

    // From AirPlay's SDP line "a=fmtp:96 352 0 16 40 10 14 2 255 0 0 44100".
    static fromFmtp(fmtp) {
        const f = fmtp.trim().split(/\s+/).map(Number);
        return new AlacDecoder({
            frameLength: f[1], bitDepth: f[3], pb: f[4], mb: f[5], kb: f[6],
            numChannels: f[7], maxRun: f[8], sampleRate: f[11],
        });
    }

    // From the 24-byte ALACSpecificConfig ("magic cookie") that MP4 and CAF files carry.
    static fromCookie(cookie) {
        let c = cookie;
        if (c.length >= 36 && c.toString('latin1', 4, 8) === 'alac') c = c.subarray(12);
        return new AlacDecoder({
            frameLength: c.readUInt32BE(0), bitDepth: c[5], pb: c[6], mb: c[7], kb: c[8],
            numChannels: c[9], maxRun: c.readUInt16BE(10), sampleRate: c.readUInt32BE(20),
        });
    }

    // Decode one packet into interleaved 16-bit stereo (mono is duplicated to both sides).
    // Returns an Int16Array of frames * 2 samples.
    decode(packet) {
        const cfg = this.config;
        const bits = new BitReader(packet);
        let out = null;
        let frames = cfg.frameLength;
        let channel = 0;
        for (;;) {
            if (bits.pos + 3 > bits.end) break;
            const tag = bits.read(3);
            if (tag === ID_END) break;
            if (tag === ID_SCE || tag === ID_LFE || tag === ID_CPE) {
                const pair = tag === ID_CPE;
                const res = this.element(bits, pair);
                frames = res.frames;
                if (!out) out = new Int16Array(frames * 2);
                if (pair) {
                    this.unmix(out, frames, res.mixBits, res.mixRes);
                } else {
                    for (let i = 0; i < frames; i++) {
                        const s = (this.mixU[i] << 16) >> 16;
                        out[i * 2] = s;
                        if (channel === 0) out[i * 2 + 1] = s;
                    }
                }
                channel += pair ? 2 : 1;
                if (channel >= 2) break;
            } else if (tag === ID_FIL) {
                let count = bits.read(4);
                if (count === 15) count += bits.read(8) - 1;
                bits.skip(count * 8);
            } else if (tag === ID_DSE) {
                bits.read(4); // element instance tag
                const align = bits.read(1);
                let count = bits.read(8);
                if (count === 255) count += bits.read(8);
                if (align) bits.align();
                bits.skip(count * 8);
            } else {
                throw new Error(`Unsupported ALAC element ${tag}`);
            }
            if (bits.pos > bits.end) throw new Error('ALAC frame ran out of data');
        }
        return out || new Int16Array(frames * 2);
    }

    // One single-channel or channel-pair element into mixU (and mixV).
    element(bits, pair) {
        const cfg = this.config;
        bits.read(4); // element instance tag
        if (bits.read(12) !== 0) throw new Error('Bad ALAC element header');
        const header = bits.read(4);
        const partial = header >> 3;
        let bytesShifted = (header >> 1) & 3;
        const escape = header & 1;
        if (bytesShifted === 3) throw new Error('Bad ALAC shift');
        let frames = cfg.frameLength;
        if (partial) frames = ((bits.read(16) << 16) | bits.read(16)) >>> 0;
        if (frames > cfg.frameLength) throw new Error('ALAC frame longer than the stream allows');
        const chanBits = cfg.bitDepth - bytesShifted * 8 + (pair ? 1 : 0);
        let mixBits = 0, mixRes = 0;
        const chans = pair ? 2 : 1;

        if (!escape) {
            mixBits = bits.read(8);
            mixRes = (bits.read(8) << 24) >> 24;
            const params = [];
            for (let ch = 0; ch < chans; ch++) {
                let h = bits.read(8);
                const mode = h >> 4, denShift = h & 15;
                h = bits.read(8);
                const pbFactor = h >> 5, num = h & 31;
                const coefs = new Int16Array(32);
                for (let i = 0; i < num; i++) coefs[i] = (bits.read(16) << 16) >> 16;
                params.push({ mode, denShift, pbFactor, num, coefs });
            }
            // Shifted-off low bytes come next; 16-bit output drops them, as the reference does.
            if (bytesShifted) bits.skip(bytesShifted * 8 * chans * frames);
            for (let ch = 0; ch < chans; ch++) {
                const p = params[ch];
                const pb = Math.floor((cfg.pb * p.pbFactor) / 4);
                const st = { pos: bits.pos };
                dynDecomp(bits.buf, st, this.predictor, frames, chanBits, cfg.mb, pb, cfg.kb, bits.end);
                bits.pos = st.pos;
                const dest = ch === 0 ? this.mixU : this.mixV;
                if (p.mode !== 0) unpcBlock(this.predictor, this.predictor, frames, null, 31, chanBits, 0);
                unpcBlock(this.predictor, dest, frames, p.coefs, p.num, chanBits, p.denShift);
            }
        } else {
            const raw = cfg.bitDepth;
            const shift = 32 - raw;
            for (let i = 0; i < frames; i++) {
                this.mixU[i] = (bits.read(raw) << shift) >> shift;
                if (pair) this.mixV[i] = (bits.read(raw) << shift) >> shift;
            }
            bytesShifted = 0;
        }
        return { frames, mixBits, mixRes };
    }

    unmix(out, frames, mixBits, mixRes) {
        const u = this.mixU, v = this.mixV;
        if (mixRes !== 0) {
            for (let j = 0; j < frames; j++) {
                const l = u[j] + v[j] - ((mixRes * v[j]) >> mixBits);
                out[j * 2] = (l << 16) >> 16;
                out[j * 2 + 1] = ((l - v[j]) << 16) >> 16;
            }
        } else {
            for (let j = 0; j < frames; j++) {
                out[j * 2] = (u[j] << 16) >> 16;
                out[j * 2 + 1] = (v[j] << 16) >> 16;
            }
        }
    }
}

module.exports = { AlacDecoder };
