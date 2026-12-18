<div align="center">

<img src="favicon.ico" width="96" alt="Lossless Audio Stream Server icon">

# FFmpeg Lossless Audio Streaming Server

**Stream your PC's audio input to the iPods, phones and media players of the golden age.**<br>
A tiny FFmpeg + Node.js server for your LAN, built to play on hardware as old as a 4th-gen iPod touch.

[![Download](https://img.shields.io/badge/download-Releases-555555?logo=github&logoColor=white)](https://github.com/the-platapus/Lossless-Audio-Stream-Server/releases)
[![Node.js](https://img.shields.io/badge/Node.js-Express-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-required-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org)
[![Capture: Windows · macOS · Linux](https://img.shields.io/badge/capture-Windows%20·%20macOS%20·%20Linux-0078d4)](#requirements)
[![CPUs: x64 · ARM · MIPS · more](https://img.shields.io/badge/CPUs-x64%20·%20ARM%20·%20MIPS%20·%20more-6e5494)](#platforms-and-cpus)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Synced mode](#synced-mode) · [Cast speakers](#google-cast-speakers) · [AirPlay](#airplay-input) · [Platforms](#platforms-and-cpus) · [Settings](#settings-and-configjson) · [Known issues](#known-issues)

</div>

<table>
<tr>
<td width="33%" valign="top">📻 <b>Old hardware first</b><br>An iOS 6-style page with a plain <code>&lt;audio&gt;</code> player and old-school XHR, so even a 4th-gen iPod touch plays it.</td>
<td width="33%" valign="top">🎧 <b>320 kbps AAC</b><br>FFmpeg encodes your input to AAC at 320 kbps by default. Every flag lives in <code>config.json</code>.</td>
<td width="33%" valign="top">📱 <b>Symbian too</b><br>S60 and Belle phones play the full-quality stream through a third-party player app.</td>
</tr>
<tr>
<td valign="top">🎛️ <b>Pick the input in the browser</b><br>Line in, mic or what the computer is playing, on Windows, macOS or Linux, chosen on the Settings page.</td>
<td valign="top">🔌 <b>Nothing left running</b><br>Each listener gets its own FFmpeg, stopped the moment they disconnect.</td>
<td valign="top">📦 <b>Single executables</b><br>Prebuilt for PCs, Macs and Raspberry Pis (x64, arm64, armv7), so there's no Node.js to install. FFmpeg is the only thing to add.</td>
</tr>
</table>

## How it works

```mermaid
flowchart LR
    input["Line in / mic / what's playing<br/>DirectShow, AVFoundation,<br/>PulseAudio or ALSA"] --> ffmpeg["FFmpeg<br/>AAC 320 kbps, ADTS"]
    ffmpeg --> server["Node.js server<br/>port 6160, /stream"]
    server -- LAN --> ipod["iPod touch 4G<br/>Safari"]
    server -- LAN --> symbian["Symbian S60 / Belle<br/>player app"]
    server -- LAN --> browser["Any browser"]
```

When a device opens `/stream`, the server starts FFmpeg with the flags in `config.json` and pipes its output straight into the response as `audio/aac`. When the device disconnects, that FFmpeg is stopped.

## Synced mode

Open **Synced Mode** from the player page (`/sync.html`) and tap **Start**. Every device on that page plays the same moment at the same time, in lossless 16-bit PCM. It's built for old hardware first: the page is plain ES5, written for Safari on an iPod touch 4G.

```mermaid
flowchart LR
    input["Line in / mic"] --> ffmpeg["One FFmpeg<br/>16-bit PCM"]
    ffmpeg --> hub["sync.js<br/>timestamps each chunk"]
    hub -- "WebSocket /sync" --> a["iPod touch 4G"]
    hub -- "WebSocket /sync" --> b["Old Android"]
    hub -- "WebSocket /sync" --> c["Any browser"]
```

How it stays in step:

1. **One capture, one timeline.** All synced listeners share a single FFmpeg. The server cuts its output into chunks of 4096 frames (about 93 ms) and stamps each one with when it should be heard, on the server's clock: capture time plus the playout delay (1 s by default).
2. **Clock sync.** Each page pings the server about once a second and works out the offset between the two clocks the way NTP does, trusting the fastest round trips.
3. **Scheduled playback.** Chunks are queued as Web Audio buffers about a second ahead, at the exact time on the device's audio clock. Old iOS pauses JavaScript while you scroll; queued audio keeps playing.
4. **Drift correction.** Clocks drift apart slowly, so the page resamples up to 0.1% faster or slower to stay on time, which you can't hear. When no correction is needed and the sample rates match, samples go through untouched. If a device falls more than 60 ms out (after a Wi-Fi stall, say), it restarts at the right spot.

The server also follows the capture card's clock, which drifts against the computer's, so long sessions don't slowly run out of buffer.

### Devices

| Device | Synced mode |
|---|---|
| iPod touch 4G, iOS 6 and newer (Safari) | Yes. Set the latency trim once. |
| iOS 5 and older | No Web Audio. Use the normal stream. |
| Chrome on Android 4.x and newer | Yes. Set the latency trim once; old Android adds a lot of output delay. |
| Android stock browser (4.3 and older), Symbian | No. Use the normal stream. |
| Current Chrome, Firefox, Edge | Yes. Output delay is measured automatically. |

The old-device rows follow from what those browsers support, and the old-device code path was tested in desktop Chrome with `legacy=1`. On real hardware, a Galaxy S3 (stock Android 4.3, Chrome) has played in step with a OnePlus 8 (crDroid, Brave) and a Linux laptop's browser. The iPod rows haven't been tried on the real hardware yet.

**Don't listen on the server computer while it captures its own sound output.** If the input is that computer's output (a PulseAudio/PipeWire monitor, Stereo Mix, BlackHole), a browser on the same computer playing the stream feeds it straight back into the input, so every sound, chimes included, repeats forever. With AirPlay as the input that's fine, but when the sender stops, the server falls back to the capture input and the loop starts.

### Latency trim

Old browsers can't tell how long audio takes to leave the speaker, so each device has a **latency trim**, saved on that device. Turn on **Click test**: every device ticks once a second at the same moment. Raise the trim on a device that ticks late, lower it on one that ticks early, until the ticks land together. Steps of 5 ms or more realign at once.

### Settings

Synced mode listens to the same input as `/stream`. These optional keys go in `config.json`:

```json
"sync": {
  "rate": 44100,
  "delayMs": 1000,
  "chunkFrames": 4096,
  "input": ["-f", "pulse", "-i", "default"]
}
```

| Key | Default | What it does |
|---|---|---|
| `rate` | `44100` | Sample rate of the PCM sent to listeners. About 1.4 Mbps per listener at 44.1 kHz. |
| `delayMs` | `1000` | Playout delay. Raise it if old devices on weak Wi-Fi keep restarting. |
| `chunkFrames` | `4096` | Frames per chunk. |
| `input` | the input part of `ffmpeg` | FFmpeg input flags for synced mode only. On Linux, use `["-f", "pulse", "-i", "default"]`, or `"@DEFAULT_MONITOR@"` in place of `"default"` to send whatever the PC is playing. |

<details>
<summary>Debug options</summary>

Add these to the `/sync.html` address to test the sync from one machine:

| Option | Does |
|---|---|
| `solo=L` or `solo=R` | Play only one channel. Two tabs, one per channel, can be recorded and compared. |
| `skew=<ms>` | Shift this page's clock. |
| `drift=<ppm>` | Make this page's clock run fast or slow. |
| `legacy=1` | Ignore modern timing APIs and take the same path as an old iPod. |

In the browser console, `syncDebug()` returns the current error, speed correction, clock offset and restart count.

</details>

## Google Cast speakers

Open **Speakers** from the player page (`/speakers.html`). It lists the Google Cast speakers, groups and stereo pairs on your network. Tap **Play** on one and it joins Synced Mode, in step with the browsers. There's nothing to install on the speaker and no Google developer registration.

```mermaid
flowchart LR
    hub["sync.js<br/>timestamped chunks"] --> cast["cast.js<br/>picks what each frame carries"]
    cast -- "endless WAV over HTTP" --> home["Google Home / Nest<br/>built-in player"]
    home -. "how far in it is, about once a second" .-> cast
```

How it lines up a speaker you can't run code on:

1. **The speaker's own player.** The server starts the speaker's built-in media player and gives it an endless lossless WAV at `/cast/stream/...`. The speaker buffers it however it likes.
2. **Ask where it is.** About once a second the server asks the speaker how far into that stream it is. From the fastest replies it works out when each frame it sends will actually be heard.
3. **Fill the frames to fit.** Each frame gets the captured audio that's due at the moment it will be heard. At the start, or after the speaker stalls, the server skips ahead or pads with silence to line up. After that it steers the way the browsers do: it measures how fast the speaker's clock runs and resamples to match, up to 0.1% faster or slower.
4. **Pairs and groups.** A stereo pair or group plays through its leader, which keeps its members in step with each other.

Speakers don't report their own output delay, so each one has a **trim**, saved on the server. Turn on **Click test** on the Speakers page and in Synced Mode on a phone next to the speaker: both tick on the same moments. Raise the speaker's trim if it ticks late, lower it if early.

Settings go in `config.json`:

```json
"cast": {
  "devices": [{ "name": "Kitchen", "ip": "192.168.1.50", "port": 8009 }]
}
```

| Key | What it does |
|---|---|
| `devices` | Speakers to list even when discovery can't see them, such as when multicast is blocked or the speaker is on another subnet. |
| `trims` | Written by the Speakers page: each speaker's trim in ms. |

Things to know:

- **Delay.** In sync, a speaker holds about `sync.delayMs` minus the capture delay in its buffer. If a speaker on weak Wi-Fi keeps re-buffering, raise `sync.delayMs`. That delays every listener, browsers included.
- **Not bit-exact.** Speaker clocks always drift a little, so audio to a speaker is resampled by a few parts per million. Browsers whose clocks match still get untouched samples.
- **Firewall.** The speaker must be able to reach the server on port 6160, and discovery uses multicast DNS (UDP 5353).
- **Output only.** Phones can't cast *to* this server: they only cast to devices carrying Google-signed certificates. Apple devices can play to it with [AirPlay](#airplay-input) instead.
- **Testing so far.** Tested against a simulated speaker on the same machine: its clock ran 150 ppm fast, it buffered 2 s before playing, its replies came with up to 30 ms of random delay, and its download stalled for 1.5 s mid-stream. It lined up within 3 s of starting and of the stall. Once it had learned the speaker's clock speed (about 30 s), it stayed within 2.5 ms of the browsers, and mostly within 1 ms. On real hardware it has since cast to Bagga, a Google Cast speaker pair, alongside a phone in Synced Mode, and played perfectly by ear, across a switch to AirPlay too. The pair buffered about 8 s before playing, which the server skipped to line up within 10 s of starting. In the first few minutes it then made a handful of 40–50 ms corrections.

## AirPlay input

The server shows up as an AirPlay speaker. Pick it on an iPhone, iPad or Mac (Control Center, the AirPlay button in an app, or the sound menu), and whatever plays there goes to every listener: the normal stream, Synced Mode and Cast speakers.

```mermaid
flowchart LR
    phone["iPhone / iPad / Mac"] -- "ALAC over RTP" --> ap["airplay.js<br/>decode, time, pace"]
    ap -- "44.1 kHz PCM" --> hub["sync.js<br/>Synced Mode"]
    ap -- "44.1 kHz PCM" --> stream["/stream<br/>FFmpeg per listener"]
    hub --> cast["Cast speakers"]
```

How it works:

1. **Found like any AirPlay speaker.** The server announces itself over multicast DNS, as the original AirPlay (the AirPort Express protocol, also called RAOP). It shares UDP 5353 with the system's own mDNS service.
2. **Lossless in, lossless out.** Senders send Apple Lossless (ALAC) over RTP. The server decodes it with a port of Apple's reference decoder, so every sample is exactly what the sender sent. If a packet goes missing, the server asks the sender for it again.
3. **Played when the sender wants it.** Senders say when each moment of audio should be heard, normally 2 s after they send it, and delay their own video to match. The server keeps to that time, so a video on the phone stays in step with the sound. That works while `sync.delayMs` is at least 250 ms shorter than the sender's delay; past that, sound plays later than the sender asked.
4. **It becomes the input.** While a sender is connected, AirPlay replaces the capture input. Listeners restart once when it switches over, and once more when the sender leaves. With no capture input set, AirPlay is always the input, and listeners hear silence until something plays.

The sender's volume slider sets the level, spread over 60 dB. At full volume the audio passes through untouched. One sender plays at a time, and the newest one takes over. The player page shows who's playing and the track name.

Settings go in `config.json`:

```json
"airplay": {
  "name": "Living Room",
  "port": 6161
}
```

| Key | Default | What it does |
|---|---|---|
| `enabled` | `true` | Set to `false` to hide the server from AirPlay. |
| `name` | `Lossless Audio Stream` | The name senders show. |
| `port` | `6161` | TCP port for AirPlay control. Audio uses UDP on ports picked at startup. |
| `volume` | `true` | Set to `false` to ignore the sender's volume slider and always pass audio through untouched. |

Restart the server after changing these.

### Status chimes

When a sender connects, a soft C major chord plays through every listener, arpeggiated upward (C, E, G). When another sender takes over, it plays again. When the sender leaves, the same chord plays downward (G, E, C). When something fails, two low notes play one after the other (E-flat 3, then C3). That happens when:

- an AirPlay sender is refused, for example for an unsupported format or an encryption key that won't open
- a sender's audio can't be decoded
- a sender's connection drops without it saying it's stopping (a normal stop gets the falling chord)
- the capture input dies while people are listening (the chime plays once the server has it running again)
- a Cast speaker fails

At most one error chime plays every 10 s, so a failure that keeps repeating doesn't chime over and over; a dropped sender then gets the falling chord instead. Chimes play one after another, never on top of each other.

Chimes play at half the stream's volume: they follow the sender's volume slider, and once the sender has left they keep its last setting. When the capture input plays, which has no volume control, they peak at half of full scale. They're mixed into the shared stream about 0.3 s after the event, after any input switch, so browsers in Synced Mode and Cast speakers all hear them together. The normal `/stream` doesn't get them. Apart from the moment a chime plays, the audio stays untouched.

```json
"chimes": { "enabled": true, "volume": 0.5 }
```

| Key | Default | What it does |
|---|---|---|
| `enabled` | `true` | Set to `false` for no chimes. |
| `volume` | `0.5` | Chime peak level as a share of the stream's volume, 0 to 1. It's added on top of whatever is playing. |

Things to know:

- **Encrypted like an AirPort Express.** Senders usually encrypt audio to the AirPort Express's key and check that the speaker can sign their challenge with it. The server carries that key, public since 2011 and used by every open-source AirPlay receiver (this copy comes from shairport-sync), so encrypted and unencrypted senders both work.
- **Firewall.** Senders must reach TCP 6161 and the server's UDP ports. On Windows, allow Node (or the executable) when asked. Discovery uses UDP 5353.
- **Original AirPlay, not AirPlay 2.** Senders can pick it as their one speaker, but not group it with other AirPlay 2 speakers.
- **44.1 kHz in.** AirPlay is always 44.1 kHz. If `sync.rate` is something else, Synced Mode resamples it with FFmpeg.
- **Testing so far.** Tested on Linux with PipeWire's AirPlay sender and with a test sender that sends a file untouched, both with and without encryption. Through the test sender, PCM and ALAC both arrived bit-exact, and played within 0.5 ms of when the sender asked. With 5% of packets dropped, every one was sent again and the audio stayed bit-exact. Pause and resume, sender volume, track names, a second sender taking over, and every chime, error chimes included, all worked. PipeWire's sync messages are a few ms uneven, so playback ran up to about 5 ms early for the first half-minute. An iPhone 13 has since played through it in Synced Mode to three listeners at once: a Galaxy S3 (stock firmware, Chrome), a OnePlus 8 (crDroid, Brave) and the server's own Linux laptop in a browser, with trims of -2 ms on the laptop and 0 ms on the OnePlus. They stayed in step by ear with no dropouts, and when the OnePlus slept (closing Brave) and woke again, it rejoined and caught back up by itself. It hasn't been tried on Windows yet.

## Requirements

- **FFmpeg** installed and on your `PATH`. AirPlay into Synced Mode and Cast speakers works without it; capturing an input and `/stream` need it.
- **A capture input FFmpeg can open.** The server picks the driver for the system it runs on:
  - **Windows:** DirectShow. In Windows sound settings, enable your input; *Stereo Mix* captures what the PC plays.
  - **macOS:** AVFoundation. Microphones and line ins work; to capture what the Mac plays, add a loopback device such as BlackHole.
  - **Linux:** PulseAudio, which PipeWire also provides, when a sound server is running. Its *Monitor of…* devices capture what the computer plays. Otherwise it uses ALSA, as on a headless Raspberry Pi with a USB sound card.
- **Node.js 12 or newer**, to run from source. The prebuilt executables bring their own (Node.js 24; 22 on 32-bit ARM).
- The server and your devices on the **same network**.

## Platforms and CPUs

> **Experimental: every CPU except x86-64.** The server has only been used for real on an x86-64 Linux laptop. On every other CPU in this table, it has only passed the automated tests in GitHub's CI: on real ARM machines for arm64, under emulation for the rest. That goes for the arm64, armv7 and Apple Silicon executables too. None of them has played audio to a real listener yet, so expect rough edges.

The server is plain JavaScript and needs no compiled modules, so it runs anywhere Node.js and FFmpeg do. Audio is little-endian on the wire whatever the CPU, so big-endian machines work too. What decides where it can run is whether Node.js exists for the CPU:

| CPU | Typical devices | Node.js | FFmpeg | Capture | Prebuilt executable | Tested |
|---|---|---|---|---|---|---|
| **x86-64** | PCs, Intel Macs | Official builds, every distro | Everywhere | DirectShow, AVFoundation, PulseAudio, ALSA | `win-x64`, `macos-x64`, `linux-x64` | Tests in CI on Linux (Node.js 12, 18, 20 and 24) and Windows; Linux and Windows executables start and serve. Also used for real on a Linux laptop (iPhone over AirPlay to a phone in Synced Mode). Intel Mac executable built but not run. |
| **arm64** (aarch64, 64-bit armv8) | Raspberry Pi 3, 4 and 5 on a 64-bit OS, Apple Silicon Macs, Windows on Arm, ARM servers | Official builds, every distro | Distro packages, Homebrew, static builds | PulseAudio or ALSA, AVFoundation, DirectShow | `linux-arm64`, `macos-arm64`, `win-arm64` | Tests in CI on ARM Linux, Apple Silicon and Windows on Arm machines; all three executables start and serve. Raspberry Pi not tried yet. |
| **armv7** (armhf, also armv8 boards on a 32-bit OS) | Raspberry Pi 2, or 3 and 4 on 32-bit Raspberry Pi OS | Official builds up to Node.js 22 (24 dropped them); Debian's armhf package (Node.js 20 in Debian 13) | Distro packages, static builds | ALSA or PulseAudio | `linux-armv7` | Tests in CI under emulation (Node.js 22); the executable starts and serves under emulation. |
| **armv6** | Raspberry Pi 1, Zero, Zero W | Unofficial builds (`armv6l`) up to Node.js 22 | Raspberry Pi OS | ALSA | From source | Not tried. Too slow for `/stream`; see below. |
| **mipsel** (MIPS, little-endian) | Routers with MediaTek MT7621 and similar, MIPS boards | Debian 12 (Node.js 18). OpenWrt 23.05 (Node.js 18), but only on chips with an FPU, which few routers have. Node.js 18 is the last for 32-bit MIPS: OpenWrt 24.10 and Debian 13 moved to Node.js 20 without it. | Debian 12, OpenWrt | ALSA (USB sound card) | From source | Tests in CI under emulation, in Debian 12. |
| **mips64el** | Loongson 3, Cavium boards | Debian 12 (Node.js 18) | Debian 12 | ALSA | From source | Tests in CI under emulation, in Debian 12. |
| **mips** (MIPS, big-endian) | Routers with Atheros/Qualcomm (ath79) chips | **None new enough.** The last build anywhere is Debian 10's Node.js 10; the server needs 12 or newer. | — | — | — | Can't run here. |
| **riscv64** | VisionFive 2, Milk-V, Lichee Pi 4A | Debian 13 (Node.js 20), unofficial builds | Debian | ALSA or PulseAudio | From source | Tests in CI under emulation, in Debian 13. |
| **i386** (32-bit x86) | Old PCs and netbooks | Debian 13 (Node.js 20); official Windows x86 builds up to Node.js 22 | Distro packages | ALSA or PulseAudio, DirectShow | From source | Tests in CI in 32-bit Debian 13. |
| **ppc64le** | IBM POWER | Official builds | Distro packages | ALSA or PulseAudio | From source | Tests in CI under emulation. |
| **s390x** (big-endian) | IBM Z mainframes | Official builds | Distro packages | No sound hardware: AirPlay in, listeners out | From source | Tests in CI under emulation. Big-endian, so it checks the byte-order handling. |

**Android.** [Termux](https://termux.dev) has current Node.js and FFmpeg (`pkg install nodejs ffmpeg`), so a phone or tablet can run the server from source. Android doesn't let a terminal app record what other apps play, so use AirPlay as the input there. Not tried yet.

**Running from source** is the same everywhere: install Node.js and FFmpeg from the table, `git clone` the repo and run `npm start` (or `node server.js`). Express comes with the repo, so there's nothing else to install; `npm install` would also fetch the build tools, which only building the executables needs. On Debian, Ubuntu and Raspberry Pi OS:

```bash
sudo apt install nodejs ffmpeg git
git clone https://github.com/the-platapus/Lossless-Audio-Stream-Server.git
cd Lossless-Audio-Stream-Server
node server.js
```

### How much it needs

- **Memory.** About 75 MB for the server itself (Node.js 24 on x64), plus a few MB per FFmpeg. A 128 MB router is too tight for Node.js; 256 MB and up is fine.
- **AirPlay.** Decoding Apple Lossless takes about 1% of one core of an Intel i5-8265U laptop (89× faster than real time).
- **Synced Mode and Cast speakers.** One capture shared by every listener, sent as plain PCM: little CPU per listener, about 1.4 Mbit/s of network each.
- **`/stream`** is the heavy part: each listener gets its own FFmpeg encoding AAC at 320 kbps, which takes about 15% of one i5-8265U core. Expect several times that per listener on a Raspberry Pi 3 or 4 (an estimate; not measured yet), and on a Pi Zero or a router not even one stream in real time. There, use Synced Mode, Cast speakers, or a lower `-b:a` in `config.json`.

## Quick start

### From source

```bash
git clone https://github.com/the-platapus/Lossless-Audio-Stream-Server.git
cd Lossless-Audio-Stream-Server
npm install
npm start
```

On Windows you can also double-click `START_SERVER.bat`; on Linux and macOS there's `./start_server.sh`.

### Prebuilt executable

[Releases](https://github.com/the-platapus/Lossless-Audio-Stream-Server/releases) has one file per system and CPU, named `the-platapus-audio-streamer-` plus the ending below. The ARM files (`win-arm64`, `macos-arm64`, `linux-arm64`, `linux-armv7`) are experimental builds: they pass the automated tests but haven't been used on real hardware yet (see [Platforms and CPUs](#platforms-and-cpus)).

| File ends in | For |
|---|---|
| `win-x64.exe`, `win-arm64.exe` | Windows on Intel/AMD, Windows on Arm |
| `macos-arm64`, `macos-x64` | Apple Silicon Macs, Intel Macs |
| `linux-x64` | Linux PCs |
| `linux-arm64` | Raspberry Pi 3, 4 and 5 on a 64-bit OS, other 64-bit ARM Linux |
| `linux-armv7` | Raspberry Pi 2, 3 and 4 on a 32-bit OS, other 32-bit ARM Linux |

Put FFmpeg on your `PATH` and run it. It keeps `config.json` next to itself. On Linux and macOS, make it runnable first with `chmod +x <file>`. On macOS, if it's blocked as unverified, run `xattr -d com.apple.quarantine <file>`. The Linux files are static, so they run on any distribution, Alpine included. Other CPUs run from source (see [Platforms and CPUs](#platforms-and-cpus)).

The executables on the Releases page date from September 2025 (x64 only, the older names `-win.exe`, `-linux` and `-macos`). The ones above come with the next release, so run from source for the latest code until then.

### Listen

The console prints the address:

```
✅ Server running at: http://192.168.1.20:6160, press Q to stop server.
```

Open that address on your device. The player starts by itself; tap play if it doesn't. Press **Q** in the console to stop the server.

## Settings and `config.json`

Open **Audio Settings** from the player page (`/settings.html`), pick your input under **Audio Input Device** and tap **Set Device**. The next listener gets the new input; until an input is set, `/stream` answers "No audio input selected."

Everything is stored in `config.json`, next to `server.js` (or the executable). The repo ships one set to `Line In (High Definition Audio Device)`, a Windows device. On macOS and Linux the server treats it as no input (AirPlay still works) and says so in the console; pick your own device on the Settings page and it switches to that system's driver. If `config.json` is missing, the server writes the defaults when it starts, with the capture driver for that system (`dshow`, `avfoundation`, `pulse`, `alsa` or `oss`). On Windows:

```json
{
  "selectedDevice": null,
  "ffmpeg": [
    "-f", "dshow",
    "-i", "audio=default",
    "-c:a", "aac",
    "-b:a", "320k",
    "-fflags", "+bitexact",
    "-f", "adts",
    "pipe:1"
  ]
}
```

| Flags | What they do |
|---|---|
| `-f <driver> -i <device>` | Where to capture from. **Set Device** rewrites both. Windows: `-f dshow -i audio=<name>`. macOS: `-f avfoundation -i :<name>`. Linux: `-f pulse -i <source>` or `-f alsa -i <device>` (`default`, `hw:1,0`, …). |
| `-c:a aac -b:a 320k` | Encode to AAC at 320 kbps. |
| `-fflags +bitexact` | Leave out encoder version and build details, so the output only depends on the input. |
| `-f adts pipe:1` | Write raw AAC frames (ADTS) to standard output, which the server streams. |

The server reads `config.json` for every new listener, so edits apply on the next connection without a restart. The stream is always sent as `audio/aac`, so keep an AAC (ADTS) output for players to accept it.

<details>
<summary>All routes</summary>

| Route | Method | Does |
|---|---|---|
| `/` | GET | The player (`public/index.html`) |
| `/settings.html` | GET | Audio settings |
| `/stream` | GET | The live AAC stream, one FFmpeg per listener |
| `/sync.html` | GET | The synced player |
| `/sync` | WebSocket | Timestamped PCM chunks and clock pings for synced mode |
| `/speakers.html` | GET | The Cast speakers page |
| `/airplay/status` | GET | The AirPlay input: whether a sender is connected or playing, who, and the track, as JSON |
| `/cast/devices` | GET | Cast speakers found, with each one's state, as JSON. Starts a new search if the last one is over 30 s old. |
| `/cast/scan` | POST | Searches the network for Cast speakers now |
| `/cast/play`, `/cast/stop` | POST | Start or stop playing on speaker `id` |
| `/cast/trim` | POST | Sets speaker `id`'s trim to `ms` |
| `/cast/volume` | POST | Sets playing speaker `id`'s volume to `level` (0 to 1) |
| `/cast/clicks` | POST | Turns the speakers' click test `on` (1) or off (0) |
| `/cast/stream/<token>.wav` | GET | The stream a speaker plays; only the speaker is given the token |
| `/devices` | GET | Audio inputs for this system's capture driver, with readable names, and the selected one, as JSON |
| `/set-device` | POST | Saves `device` as the input |
| `/set-ffmpeg` | POST | Saves `args` as the FFmpeg output flags |
| `/logs` | GET | The last 200 log lines |
| `/ffmpeg-args` | GET | The current output flags |
| `/reset-config` | POST | Rewrites `config.json` with the defaults for this system's capture driver |

</details>

## Known issues

- **Slight audio artifacts on pre-2011 Apple devices**, due to pushing those damn things to their limits.
- **The FFmpeg Arguments box in Settings doesn't save.** The form posts to `/set-ffmpeg-raw`, but the server listens on `/set-ffmpeg`. Edit `config.json` instead.
- **Synced mode stops when an iPhone or iPod locks.** iOS suspends Web Audio when the screen turns off, so keep the screen on. iPhones also mute Web Audio in silent mode. The normal stream keeps playing in both cases.
- **Synced mode opens the input a second time** while someone is also on `/stream`. Not tested on DirectShow yet.
- **AirPlay has only been tried with one iPhone so far**, an iPhone 13, playing to up to three listeners at once. Macs and other iPhones haven't been tried yet.
- **Cast has only been tried on one real speaker pair so far**, Bagga. Single speakers and other Google Home and Nest models haven't been tried yet.
- **CPUs other than x86-64 are experimental.** They pass the automated tests, but none has been used for real yet. See [Platforms and CPUs](#platforms-and-cpus).
- **Capture on macOS and Windows on Arm hasn't been tried on real hardware yet.** Listing devices and naming them for FFmpeg follow FFmpeg's documented output; Linux capture (PulseAudio and ALSA) has been tried.

## Tests

```bash
npm test
```

No extra installs needed; tests that need FFmpeg skip themselves without it. They check that:

- Apple Lossless decodes bit-exact against FFmpeg's own decoder.
- An AirPlay sender (plain PCM, and encrypted ALAC) reaches Synced Mode sample for sample.
- The Cast speaker stream keeps the samples intact, resampled or not.
- The Synced Mode page reads the server's packets right.
- The capture driver and device names are right on each system.

`npm test` runs everything twice: once as usual, and once with the big-endian code forced on, so that code is checked even on a little-endian PC. [`.github/workflows/test.yml`](.github/workflows/test.yml) runs the tests on every push:

- **Natively** on Linux (x64 and arm64), macOS (Apple Silicon) and Windows (x64 and Arm), and on Node.js 12, 18 and 20.
- **Under QEMU emulation** on armv7, mipsel, mips64el, riscv64, i386, ppc64le and s390x. s390x is big-endian, so it's the real test of the byte-order handling.

On some PCs, Node.js for mips64el crashes under QEMU before it runs anything. Setting `QEMU_RESERVED_VA=0x10000000000` fixes that; [`.github/mips-tests.sh`](.github/mips-tests.sh) tries it when needed.

## Building the executables

```bash
npm install
npm run build                          # all of them
node scripts/build.js linux-arm64      # or just some: linux-x64, linux-arm64, linux-armv7,
                                       # macos-x64, macos-arm64, win-x64, win-arm64
```

This runs [@yao-pkg/pkg](https://github.com/yao-pkg/pkg), the maintained successor to vercel/pkg, into `dist/`. Every target builds on any system, since the JavaScript is stored as is rather than compiled for the target. Windows executables then get their icon and name with [resedit](https://www.npmjs.com/package/resedit-cli), which leaves pkg's payload intact. 32-bit ARM uses Node.js 22, the last version built for it; everything else uses Node.js 24.

Pushing a tag like `v1.0.0` runs [`.github/workflows/release.yml`](.github/workflows/release.yml). It builds each executable on a matching machine where GitHub has one (armv7 is built on x64 and started under QEMU). It starts each one and checks it serves its pages (`node scripts/smoke.js <file>`), then publishes them as a GitHub Release. Run it by hand from the Actions tab to build without releasing.

## Project layout

| Path | What it is |
|---|---|
| `server.js` | The server: FFmpeg, the stream, settings and log routes |
| `sync.js` | Synced mode: shared capture, timestamps, WebSocket and clock pings |
| `cast.js` | Cast speakers: keeps each one in step and serves its stream |
| `cast-protocol.js` | Google Cast discovery (mDNS) and the Cast v2 connection |
| `airplay.js` | AirPlay input: mDNS announcement, RTSP, RTP, timing, and the paced PCM output |
| `alac.js` | Apple Lossless decoder, ported from Apple's reference code |
| `chimes.js` | The status chimes and how they're mixed into the stream |
| `capture.js` | Picks the capture driver for the system, names devices for it and lists them |
| `pcm.js` | Reads and writes 16-bit little-endian PCM on any CPU |
| `public/index.html` | The player page, iOS 6 style |
| `public/sync.html`, `public/sync-client.js` | The synced player (ES5, for old browsers) |
| `public/speakers.html` | The Cast speakers page (ES5) |
| `public/settings.html` | Input device, FFmpeg arguments, reset |
| `config.json` | Your input and FFmpeg flags |
| `START_SERVER.bat`, `start_server.sh` | Start the server with a double-click or from a shell |
| `favicon.ico` | The icon, also used for the Windows executable |
| `test/` | The tests (`npm test`) and a minimal AirPlay sender they use |
| `scripts/build.js`, `scripts/smoke.js` | Build the executables; start one and check it answers |
| `.github/workflows/test.yml` | Runs the tests on every CPU on each push |
| `.github/workflows/release.yml` | Builds, checks and publishes the executables when a `v*` tag is pushed |
| `preferred-device.txt` | Left over from an earlier version; the server doesn't read it |

<br>

<p align="center">Developed with ❤️ for old and iconic media players of the golden age.</p>
