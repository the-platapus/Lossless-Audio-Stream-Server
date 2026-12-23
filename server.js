const express = require('express');
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { SyncHub, syncSettings } = require('./sync');
const { CastManager } = require('./cast');
const { AirPlayReceiver, AIRPLAY_RATE, AIRPLAY_CHANNELS } = require('./airplay');
const capture = require('./capture');

const app = express();
const PORT = Number(process.env.PORT) || 6160;

const isPkg = typeof process.pkg !== 'undefined';
const baseDir = isPkg ? path.dirname(process.execPath) : __dirname;
const CONFIG_PATH = path.join(baseDir, 'config.json');

let logs = [];

// The capture driver for this machine: DirectShow, AVFoundation, PulseAudio, ALSA or OSS.
const { driver: CAPTURE_DRIVER, ffmpeg: HAVE_FFMPEG } = capture.detectDriver();

// The starting config: this machine's capture driver, no device picked yet, AAC out.
function defaultConfig() {
    return {
        selectedDevice: null,
        ffmpeg: [
            ...capture.inputArgs(CAPTURE_DRIVER, null),
            "-c:a", "aac",
            "-b:a", "320k",
            "-fflags", "+bitexact",
            "-f", "adts",
            "pipe:1"
        ]
    };
}

// Ensure config exists
if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaultConfig(), null, 2));
}

app.use(express.static(path.join(__dirname, "public")));
app.use(express.urlencoded({ extended: true }));

// Logging helper
function log(msg) {
    const timestamp = new Date().toISOString();
    const line = `[${timestamp}] ${msg}`;
    console.log(line);
    logs.push(line);
    if (logs.length > 200) logs.shift(); // Limit logs in memory
}

// Load config
function loadConfig() {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
}

function saveConfig(config) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

// Startup notes about capture on this machine.
(function checkCapture() {
    if (!HAVE_FFMPEG) {
        log("❗ FFmpeg was not found. Install it and put it on PATH to capture audio and serve /stream; AirPlay into Synced Mode works without it.");
        return;
    }
    const args = loadConfig().ffmpeg || [];
    if (!capture.inputUsable(args)) {
        log(`❗ config.json captures with "${capture.configuredDriver(args)}", which this FFmpeg doesn't have, so there's no input until you pick a device on the Settings page (it switches to "${CAPTURE_DRIVER}"). AirPlay works meanwhile.`);
    }
})();

// The config as /stream and Synced Mode see it: a device this FFmpeg can't open counts as
// none, so AirPlay stays the input instead of an FFmpeg that fails over and over.
function captureConfig() {
    const config = loadConfig();
    if (config.selectedDevice && !capture.inputUsable(config.ffmpeg || [])) config.selectedDevice = null;
    return config;
}


// APIs


app.get("/devices", async (req, res) => {
    const config = loadConfig();
    try {
        const found = await capture.listDevices(CAPTURE_DRIVER);
        const labels = {};
        for (const d of found) labels[d.name] = d.label;
        res.json({ devices: found.map(d => d.name), labels, selected: config.selectedDevice, driver: CAPTURE_DRIVER });
    } catch (err) {
        res.status(500).send("Device listing failed.");
    }
});

app.post("/set-device", (req, res) => {
    const config = loadConfig();
    config.selectedDevice = req.body.device;
    config.ffmpeg = capture.withInput(config.ffmpeg || [], CAPTURE_DRIVER, req.body.device);
    saveConfig(config);
    log(`🎙️ Device updated to: ${req.body.device}`);
    res.redirect("/settings.html");
});

app.post("/set-ffmpeg", (req, res) => {
    const config = loadConfig();
    const newArgs = String(req.body.args || '').trim().split(/\s+/).filter(Boolean);
    if (!newArgs.length) {
        log('❗ FFmpeg args not saved: the box was empty.');
        return res.redirect("/settings.html");
    }
    config.ffmpeg = [...capture.inputArgs(CAPTURE_DRIVER, config.selectedDevice), ...newArgs];
    saveConfig(config);
    log(`⚙️ FFmpeg args updated: ${config.ffmpeg.join(' ')}`);
    res.redirect("/settings.html");
});

// AirPlay input: phones and Macs can play to the server, which passes it on to listeners.
const airplay = new AirPlayReceiver({ loadConfig, log, leadMs: () => syncSettings(loadConfig()).delayMs });
airplay.start();

app.get("/airplay/status", (req, res) => res.json(airplay.status()));

// Stream route
const streamClients = new Set();

// FFmpeg arguments for /stream: the configured device, or AirPlay (fed through stdin) while
// a sender is connected or when no device is set. The output half of config.ffmpeg is kept.
function streamPlan(config) {
    const args = config.ffmpeg || [];
    if (airplay.enabled && (airplay.active || !config.selectedDevice)) {
        const i = args.indexOf('-i');
        const output = i === -1 ? args : args.slice(i + 2);
        return {
            airplay: true,
            args: ['-f', 's16le', '-ar', String(AIRPLAY_RATE), '-ac', String(AIRPLAY_CHANNELS), '-i', 'pipe:0', ...output],
        };
    }
    return config.selectedDevice ? { airplay: false, args } : null;
}

function startStreamEncoder(client) {
    const plan = streamPlan(captureConfig());
    if (!plan) {
        client.res.end();
        return;
    }
    const ff = spawn("ffmpeg", plan.args);
    const enc = { ff, airplay: plan.airplay, sink: null };
    client.enc = enc;
    if (plan.airplay) {
        enc.sink = data => { if (ff.stdin.writable) ff.stdin.write(data); };
        ff.stdin.on('error', () => {});
        airplay.addSink(enc.sink);
    }
    ff.stdout.on('data', data => { if (client.enc === enc) client.res.write(data); });
    ff.stderr.on("data", data => {
        const msg = data.toString();
        if (msg.toLowerCase().includes("error")) log(`❗ FFmpeg: ${msg}`);
    });
    ff.on('error', err => log(`❗ Could not start FFmpeg: ${err.message}`));
    ff.on('close', () => {
        if (enc.sink) airplay.removeSink(enc.sink);
        if (client.enc === enc && !client.closed) {
            streamClients.delete(client);
            client.res.end();
        }
    });
}

function stopStreamEncoder(client) {
    const enc = client.enc;
    client.enc = null;
    if (!enc) return;
    if (enc.sink) airplay.removeSink(enc.sink);
    enc.ff.kill('SIGINT');
}

app.get("/stream", (req, res) => {
    const plan = streamPlan(captureConfig());
    if (!plan) return res.status(400).send("No audio input selected.");

    res.setHeader("Content-Type", "audio/aac");
    res.setHeader("Connection", "keep-alive");

    const client = { res, enc: null, closed: false };
    streamClients.add(client);
    startStreamEncoder(client);
    log(`🔊 FFmpeg streaming started${plan.airplay ? ' from AirPlay' : ''}...`);

    req.on("close", () => {
        client.closed = true;
        streamClients.delete(client);
        log("❌ Client disconnected, killing FFmpeg.");
        stopStreamEncoder(client);
    });
});

// A sender connected or left: swap each stream's encoder onto the new input. The default
// AAC (ADTS) output carries on seamlessly across the swap.
airplay.on('change', () => {
    for (const client of streamClients) {
        const plan = streamPlan(captureConfig());
        if (!client.enc || (plan && plan.airplay === client.enc.airplay)) continue;
        stopStreamEncoder(client);
        startStreamEncoder(client);
    }
});

// Log endpoint
app.get("/logs", (req, res) => {
    res.setHeader("Content-Type", "text/plain");
    res.send(logs.join("\n"));
});

// Prefill args for settings.html
app.get("/ffmpeg-args", (req, res) => {
    const config = loadConfig();
    const userArgs = config.ffmpeg.slice(4); // Skip: -f <driver> -i <device>
    res.send(userArgs.join(" "));
});

app.post("/reset-config", (req, res) => {
    try {
        if (fs.existsSync(CONFIG_PATH)) {
            fs.unlinkSync(CONFIG_PATH);
            log("🗑️ config.json deleted.");
        }
        // Recreate with default values
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaultConfig(), null, 2));
        log("📝 config.json recreated with default values.");
        res.sendStatus(200);
    } catch (error) {
        log(`❗ Failed to reset configuration: ${error.message}`);
        res.status(500).send("Failed to reset configuration.");
    }
});

// Server
const server = app.listen(PORT, () => {
    const lan = Object.values(os.networkInterfaces()).flat().find(x => x.family === 'IPv4' && !x.internal);
    const ip = lan ? lan.address : 'localhost';
    log(`✅ Server running at: http://${ip}:${PORT}, press Q to stop server.`);
});

// Synced mode: shared capture and clock sync over WebSocket at /sync
const syncHub = new SyncHub({ loadConfig: captureConfig, log, airplay });
syncHub.attach(server);
process.on('exit', () => syncHub.stopCapture());

// Google Cast speakers fed from the synced stream (Speakers page)
const castManager = new CastManager({ hub: syncHub, loadConfig, saveConfig, log });
castManager.attach(app, server);

// Graceful shutdown
readline.emitKeypressEvents(process.stdin);
if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
}
process.stdin.on('keypress', (key) => {
    if (key.name === 'q') {
        log("🛑 Quitting server...");
        process.exit();
    }
});
