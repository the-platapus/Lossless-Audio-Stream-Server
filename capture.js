'use strict';
// The FFmpeg capture driver for this machine, how a device is named for it, and how to list
// devices. Windows: DirectShow. macOS: AVFoundation. Linux and Android (Termux): PulseAudio
// (PipeWire serves it too) when a sound server is running, else plain ALSA, which is what a
// headless Raspberry Pi or a router has. FreeBSD: OSS.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Input drivers ("D" in `ffmpeg -devices`) this FFmpeg was built with, or null without FFmpeg.
function ffmpegInputDrivers() {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-devices'], { encoding: 'utf8', timeout: 10000 });
    if (r.error || r.status !== 0) return null;
    const found = new Set();
    let table = false;
    for (const line of String(r.stdout).split('\n')) {
        if (/^\s*-+\s*$/.test(line)) { table = true; continue; }
        const m = table && line.match(/^\s*D[E. ]?\s+(\S+)/);
        if (m) for (const name of m[1].split(',')) found.add(name);
    }
    return found;
}

// Whether a PulseAudio-compatible server (PulseAudio itself, or PipeWire) is running for us.
function pulseRunning(env = process.env) {
    if (env.PULSE_SERVER) return true;
    const dirs = [env.XDG_RUNTIME_DIR, env.TMPDIR, env.PREFIX && path.join(env.PREFIX, 'tmp')].filter(Boolean);
    return dirs.some(d => fs.existsSync(path.join(d, 'pulse', 'native')));
}

// Pick a driver. `drivers` is ffmpegInputDrivers() (null: unknown, go by platform alone).
function chooseDriver(platform = os.platform(), drivers = null, pulse = pulseRunning()) {
    const has = d => !drivers || drivers.has(d);
    if (platform === 'win32') return 'dshow';
    if (platform === 'darwin') return 'avfoundation';
    if (platform === 'linux' || platform === 'android') {
        if (pulse && has('pulse')) return 'pulse';
        if (drivers && drivers.has('alsa')) return 'alsa';
        if (drivers && drivers.has('pulse')) return 'pulse';
        return 'alsa';
    }
    if (/bsd$/.test(platform) || platform === 'sunos') return 'oss';
    return 'pulse';
}

const DEFAULT_DEVICE = { dshow: 'default', avfoundation: 'default', pulse: 'default', alsa: 'default', oss: '/dev/dsp' };

// The `-i` value for a device: DirectShow wants "audio=<name>", AVFoundation ":<name or index>"
// (no video), the rest take the device name as it is.
function inputFor(driver, device) {
    const name = device || DEFAULT_DEVICE[driver] || 'default';
    if (driver === 'dshow') return `audio=${name}`;
    if (driver === 'avfoundation') return `:${name}`;
    return name;
}

// The capture half of the FFmpeg arguments: always four items, -f <driver> -i <input>.
function inputArgs(driver, device) {
    return ['-f', driver, '-i', inputFor(driver, device)];
}

// config.ffmpeg with its capture half swapped for `driver` and `device`, keeping the output half.
function withInput(args, driver, device) {
    const i = args.indexOf('-i');
    const output = i === -1 ? args : args.slice(i + 2);
    return [...inputArgs(driver, device), ...output];
}

function run(args) {
    return new Promise(resolve => {
        let out = '';
        const p = spawn('ffmpeg', args);
        const timer = setTimeout(() => p.kill('SIGKILL'), 15000);
        p.stdout.on('data', d => { out += d; });
        p.stderr.on('data', d => { out += d; });
        p.on('error', () => resolve(''));
        p.on('close', () => { clearTimeout(timer); resolve(out); });
    });
}

// Parse `ffmpeg -sources <driver>`: "* name [description] (media)", * marking the default.
function parseSources(text) {
    const devices = [];
    for (const line of text.split('\n')) {
        const m = line.match(/^([* ]) (\S+)(?: \[(.*?)\])?/);
        if (m && !/^Auto-detected/.test(line)) devices.push({ name: m[2], label: m[3] || m[2], isDefault: m[1] === '*' });
    }
    return devices;
}

// Parse `-list_devices true` output (DirectShow and AVFoundation print to stderr).
function parseListDevices(driver, text) {
    const lines = text.split('\n');
    if (driver === 'dshow') {
        return lines.filter(l => l.includes('(audio)') && l.includes('"'))
            .map(l => (l.match(/"(.*?)"/) || [])[1]).filter(Boolean)
            .map(name => ({ name, label: name }));
    }
    // AVFoundation: "[AVFoundation indev @ 0x...] [0] MacBook Pro Microphone" under the
    // "AVFoundation audio devices:" heading.
    const devices = [];
    let audio = false;
    for (const l of lines) {
        if (/AVFoundation audio devices/.test(l)) { audio = true; continue; }
        if (/AVFoundation video devices/.test(l)) { audio = false; continue; }
        const m = audio && l.match(/\]\s*\[(\d+)\]\s*(.+?)\s*$/);
        if (m) devices.push({ name: m[2], label: m[2] });
    }
    return devices;
}

// [{ name, label }] for the settings page; system-audio monitors first on PulseAudio, since
// "what this computer is playing" is the usual thing to stream.
async function listDevices(driver) {
    if (driver === 'dshow' || driver === 'avfoundation') {
        return parseListDevices(driver, await run(['-hide_banner', '-list_devices', 'true', '-f', driver, '-i', driver === 'dshow' ? 'dummy' : '']));
    }
    const devices = parseSources(await run(['-hide_banner', '-sources', driver]));
    if (driver === 'pulse') {
        devices.sort((a, b) => /\.monitor$/.test(b.name) - /\.monitor$/.test(a.name));
        devices.unshift({ name: 'default', label: 'Default input' });
    }
    if (driver === 'alsa' && !devices.some(d => d.name === 'default')) devices.unshift({ name: 'default', label: 'Default ALSA device' });
    return devices;
}

let detected = null;
// The driver for this machine and FFmpeg's input drivers (null without FFmpeg), worked out once.
function detectDriver() {
    if (!detected) {
        const drivers = ffmpegInputDrivers();
        detected = { driver: chooseDriver(os.platform(), drivers), ffmpeg: !!drivers, drivers };
    }
    return detected;
}

// The driver FFmpeg arguments capture with ("-f <driver>" before "-i"), or null.
function configuredDriver(args) {
    const f = args.indexOf('-f');
    const i = args.indexOf('-i');
    return f !== -1 && i !== -1 && f < i ? args[f + 1] : null;
}

// Whether this FFmpeg can open what `args` capture from. A config from another system (the
// repo's Windows one on Linux, say) can't. True when it's unknown.
function inputUsable(args, drivers = detectDriver().drivers) {
    const driver = configuredDriver(args);
    return !driver || !drivers || drivers.has(driver);
}

module.exports = {
    chooseDriver, inputFor, inputArgs, withInput, listDevices, detectDriver, configuredDriver, inputUsable,
    parseSources, parseListDevices, pulseRunning, ffmpegInputDrivers,
};
