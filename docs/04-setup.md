# 4 · Run it yourself

## Requirements

- **FFmpeg** installed and on your `PATH`. AirPlay into Synced Mode and Cast speakers works without it; capturing an input and `/stream` need it.
- **A capture input FFmpeg can open.** The server picks the driver for the system it runs on:
  - **Windows:** DirectShow. In Windows sound settings, enable your input; *Stereo Mix* captures what the PC plays.
  - **macOS:** AVFoundation. Microphones and line ins work; to capture what the Mac plays, add a loopback device such as BlackHole.
  - **Linux:** PulseAudio, which PipeWire also provides, when a sound server is running. Its *Monitor of…* devices capture what the computer plays. Otherwise it uses ALSA, as on a headless Raspberry Pi with a USB sound card.
- **Node.js 12 or newer**, to run from source. The prebuilt executables bring their own (Node.js 24; 22 on 32-bit ARM).
- The server and your devices on the **same network**.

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

[Releases](https://github.com/the-platapus/Lossless-Audio-Stream-Server/releases) has one file per system and CPU, named `the-platapus-audio-streamer-` plus the ending below. The ARM files (`win-arm64`, `macos-arm64`, `linux-arm64`, `linux-armv7`) are experimental builds: they pass the automated tests but haven't been used on real hardware yet (see [Platforms and CPUs](05-platforms.md)).

| File ends in | For |
|---|---|
| `win-x64.exe`, `win-arm64.exe` | Windows on Intel/AMD, Windows on Arm |
| `macos-arm64`, `macos-x64` | Apple Silicon Macs, Intel Macs |
| `linux-x64` | Linux PCs |
| `linux-arm64` | Raspberry Pi 3, 4 and 5 on a 64-bit OS, other 64-bit ARM Linux |
| `linux-armv7` | Raspberry Pi 2, 3 and 4 on a 32-bit OS, other 32-bit ARM Linux |

Put FFmpeg on your `PATH` and run it. It keeps `config.json` next to itself. On Linux and macOS, make it runnable first with `chmod +x <file>`. On macOS, if it's blocked as unverified, run `xattr -d com.apple.quarantine <file>`. The Linux files are static, so they run on any distribution, Alpine included. Other CPUs run from source (see [Platforms and CPUs](05-platforms.md)).

The executables on the Releases page date from September 2025 (x64 only, the older names `-win.exe`, `-linux` and `-macos`). The ones above come with the next release, so run from source for the latest code until then.

### Listen

The console prints the address:

```
✅ Server running at: http://192.168.1.20:6160, press Q to stop server.
```

Open that address on your device. The player starts by itself; tap play if it doesn't. Press **Q** in the console to stop the server.

## How the normal stream works

```mermaid
flowchart LR
    input["Line in / mic / what's playing<br/>DirectShow, AVFoundation,<br/>PulseAudio or ALSA"] --> ffmpeg["FFmpeg<br/>AAC 320 kbps, ADTS"]
    ffmpeg --> server["Node.js server<br/>port 6160, /stream"]
    server -- LAN --> ipod["iPod touch 4G<br/>Safari"]
    server -- LAN --> symbian["Symbian S60 / Belle<br/>player app"]
    server -- LAN --> browser["Any browser"]
```

When a device opens `/stream`, the server starts FFmpeg with the flags in `config.json` and pipes its output straight into the response as `audio/aac`. When the device disconnects, that FFmpeg is stopped.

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

---
Next: [5 · Platforms and CPUs](05-platforms.md)
