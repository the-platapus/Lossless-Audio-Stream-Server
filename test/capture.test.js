'use strict';
const assert = require('assert');
const { test, skip, has } = require('./lib');
const capture = require('../capture');

test('capture: driver per platform', () => {
    const all = new Set(['alsa', 'pulse', 'oss', 'lavfi']);
    const alsaOnly = new Set(['alsa', 'lavfi']);
    const cases = [
        ['win32', null, false, 'dshow'],
        ['darwin', null, false, 'avfoundation'],
        ['linux', all, true, 'pulse'],         // desktop Linux: PulseAudio or PipeWire running
        ['linux', all, false, 'alsa'],         // headless Pi / router: no sound server
        ['linux', alsaOnly, true, 'alsa'],     // FFmpeg built without PulseAudio (OpenWrt, static builds)
        ['linux', new Set(['pulse']), false, 'pulse'],
        ['android', all, true, 'pulse'],       // Termux with its PulseAudio
        ['linux', null, false, 'alsa'],        // FFmpeg missing: a safe guess
        ['freebsd', null, false, 'oss'],
    ];
    for (const [platform, drivers, pulse, want] of cases) {
        assert.strictEqual(capture.chooseDriver(platform, drivers, pulse), want, `${platform} pulse=${pulse}`);
    }
});

test('capture: device names become the right -i value', () => {
    assert.deepStrictEqual(capture.inputArgs('dshow', 'Line In (High Definition Audio Device)'),
        ['-f', 'dshow', '-i', 'audio=Line In (High Definition Audio Device)']);
    assert.deepStrictEqual(capture.inputArgs('avfoundation', 'MacBook Pro Microphone'), ['-f', 'avfoundation', '-i', ':MacBook Pro Microphone']);
    assert.deepStrictEqual(capture.inputArgs('pulse', null), ['-f', 'pulse', '-i', 'default']);
    assert.deepStrictEqual(capture.inputArgs('alsa', 'hw:1,0'), ['-f', 'alsa', '-i', 'hw:1,0']);
    assert.deepStrictEqual(capture.inputArgs('oss', null), ['-f', 'oss', '-i', '/dev/dsp']);
    // Swapping the input keeps the output half, even from an old Windows-style config.
    const old = ['-f', 'dshow', '-i', 'audio=default', '-c:a', 'aac', '-b:a', '320k', '-f', 'adts', 'pipe:1'];
    assert.deepStrictEqual(capture.withInput(old, 'pulse', 'x.monitor'),
        ['-f', 'pulse', '-i', 'x.monitor', '-c:a', 'aac', '-b:a', '320k', '-f', 'adts', 'pipe:1']);
});

test('capture: parses FFmpeg device lists', () => {
    const pulse = capture.parseSources([
        'Auto-detected sources for pulse:',
        '  alsa_output.pci-0000_00_1f.3.analog-stereo.monitor [Monitor of Built-in Audio Analog Stereo] (none)',
        '* alsa_input.pci-0000_00_1f.3.analog-stereo [Built-in Audio Analog Stereo] (none)',
        '',
    ].join('\n'));
    assert.deepStrictEqual(pulse.map(d => [d.name, d.label, d.isDefault]), [
        ['alsa_output.pci-0000_00_1f.3.analog-stereo.monitor', 'Monitor of Built-in Audio Analog Stereo', false],
        ['alsa_input.pci-0000_00_1f.3.analog-stereo', 'Built-in Audio Analog Stereo', true],
    ]);
    const dshow = capture.parseListDevices('dshow', [
        '[dshow @ 000001] "Integrated Camera" (video)',
        '[dshow @ 000001] "Line In (High Definition Audio Device)" (audio)',
        '[dshow @ 000001]   Alternative name "@device_cm_{33D9A762}\\wave_{1234}"',
        '[dshow @ 000001] "Microphone (USB Audio)" (audio)',
    ].join('\n'));
    assert.deepStrictEqual(dshow.map(d => d.name), ['Line In (High Definition Audio Device)', 'Microphone (USB Audio)']);
    const mac = capture.parseListDevices('avfoundation', [
        '[AVFoundation indev @ 0x7f8] AVFoundation video devices:',
        '[AVFoundation indev @ 0x7f8] [0] FaceTime HD Camera',
        '[AVFoundation indev @ 0x7f8] [1] Capture screen 0',
        '[AVFoundation indev @ 0x7f8] AVFoundation audio devices:',
        '[AVFoundation indev @ 0x7f8] [0] BlackHole 2ch',
        '[AVFoundation indev @ 0x7f8] [1] MacBook Pro Microphone',
        ': Input/output error',
    ].join('\n'));
    assert.deepStrictEqual(mac.map(d => d.name), ['BlackHole 2ch', 'MacBook Pro Microphone']);
});

test('capture: lists this machine\'s devices', async () => {
    if (!has('ffmpeg')) skip('no ffmpeg');
    const { driver } = capture.detectDriver();
    if (driver === 'dshow' || driver === 'avfoundation') skip(`${driver} needs real hardware to list`);
    const devices = await capture.listDevices(driver);
    assert.ok(devices.length > 0, `no ${driver} devices listed`);
    return `${driver}: ${devices.length} devices`;
});

test('capture: Synced Mode adds the low-latency option for its driver only', () => {
    const { captureInput } = require('../sync');
    const out = ['-c:a', 'aac', '-f', 'adts', 'pipe:1'];
    const at = (driver, device) => captureInput({ selectedDevice: device, ffmpeg: [...capture.inputArgs(driver, device), ...out] }, {});
    assert.deepStrictEqual(at('dshow', 'Line In'), ['-f', 'dshow', '-audio_buffer_size', '50', '-i', 'audio=Line In']);
    assert.deepStrictEqual(at('pulse', 'x.monitor'), ['-f', 'pulse', '-fragment_size', '3840', '-i', 'x.monitor']);
    assert.deepStrictEqual(at('alsa', 'pulse'), ['-f', 'alsa', '-i', 'pulse']); // ALSA's PulseAudio plugin: no pulse options
    assert.deepStrictEqual(at('avfoundation', 'BlackHole 2ch'), ['-f', 'avfoundation', '-i', ':BlackHole 2ch']);
});

test('capture: a config from another system counts as unusable', () => {
    const linux = new Set(['alsa', 'pulse', 'lavfi']);
    const windowsConfig = ['-f', 'dshow', '-i', 'audio=Line In (High Definition Audio Device)', '-c:a', 'aac', 'pipe:1'];
    assert.strictEqual(capture.configuredDriver(windowsConfig), 'dshow');
    assert.strictEqual(capture.inputUsable(windowsConfig, linux), false);
    assert.strictEqual(capture.inputUsable(capture.withInput(windowsConfig, 'pulse', 'default'), linux), true);
    assert.strictEqual(capture.inputUsable(windowsConfig, null), true); // FFmpeg missing: can't tell
    assert.strictEqual(capture.inputUsable(['-c:a', 'aac', 'pipe:1'], linux), true); // no capture half
});
