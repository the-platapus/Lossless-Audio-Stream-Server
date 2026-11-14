<div align="center">

<img src="favicon.ico" width="96" alt="Lossless Audio Stream Server icon">

# FFmpeg Lossless Audio Streaming Server

**Stream your PC's audio input to the iPods, phones and media players of the golden age.**<br>
A tiny FFmpeg + Node.js server for your LAN, built to play on hardware as old as a 4th-gen iPod touch.

[![Download](https://img.shields.io/badge/download-Releases-555555?logo=github&logoColor=white)](https://github.com/the-platapus/Lossless-Audio-Stream-Server/releases)
[![Node.js](https://img.shields.io/badge/Node.js-Express-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-required-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org)
[![Capture: Windows](https://img.shields.io/badge/capture-Windows%20·%20DirectShow-0078d4)](#requirements)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Settings](#settings-and-configjson) · [Known issues](#known-issues)

</div>

<table>
<tr>
<td width="33%" valign="top">📻 <b>Old hardware first</b><br>An iOS 6-style page with a plain <code>&lt;audio&gt;</code> player and old-school XHR, so even a 4th-gen iPod touch plays it.</td>
<td width="33%" valign="top">🎧 <b>320 kbps AAC</b><br>FFmpeg encodes your input to AAC at 320 kbps by default. Every flag lives in <code>config.json</code>.</td>
<td width="33%" valign="top">📱 <b>Symbian too</b><br>S60 and Belle phones play the full-quality stream through a third-party player app.</td>
</tr>
<tr>
<td valign="top">🎛️ <b>Pick the input in the browser</b><br>Line in, mic or any DirectShow device, chosen on the Settings page.</td>
<td valign="top">🔌 <b>Nothing left running</b><br>Each listener gets its own FFmpeg, stopped the moment they disconnect.</td>
<td valign="top">📦 <b>Single executables</b><br>Prebuilt with pkg, so there's no Node.js to install. FFmpeg is the only thing to add.</td>
</tr>
</table>

## How it works

```mermaid
flowchart LR
    input["Line in / mic<br/>DirectShow device"] --> ffmpeg["FFmpeg<br/>AAC 320 kbps, ADTS"]
    ffmpeg --> server["Node.js server<br/>port 6160, /stream"]
    server -- LAN --> ipod["iPod touch 4G<br/>Safari"]
    server -- LAN --> symbian["Symbian S60 / Belle<br/>player app"]
    server -- LAN --> browser["Any browser"]
```

When a device opens `/stream`, the server starts FFmpeg with the flags in `config.json` and pipes its output straight into the response as `audio/aac`. When the device disconnects, that FFmpeg is stopped.

## Requirements

- **FFmpeg** installed and on your `PATH`.
- **Windows** for capture: listing devices and the default input both use DirectShow (`-f dshow`). In Windows sound settings, enable your input and set it as the default.
- **Node.js** and npm, to run from source. The prebuilt executables bring their own Node.js 18.
- The PC and your devices on the **same network**.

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

[Releases](https://github.com/the-platapus/Lossless-Audio-Stream-Server/releases) has `the-platapus-audio-streamer-win.exe`, `-linux` and `-macos`. Put FFmpeg on your `PATH` and run it. It keeps `config.json` next to itself. The executables date from September 2025, so run from source for the latest code.

### Listen

The console prints the address:

```
✅ Server running at: http://192.168.1.20:6160, press Q to stop server.
```

Open that address on your device. The player starts by itself; tap play if it doesn't. Press **Q** in the console to stop the server.

## Settings and `config.json`

Open **Audio Settings** from the player page (`/settings.html`), pick your input under **Audio Input Device** and tap **Set Device**. The next listener gets the new input; until an input is set, `/stream` answers "No audio input selected."

Everything is stored in `config.json`, next to `server.js` (or the executable). The repo ships one set to `Line In (High Definition Audio Device)`. If it's missing, the server writes the defaults when it starts:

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
| `-f dshow -i audio=<device>` | Capture from the DirectShow device. **Set Device** rewrites the `audio=` part. |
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
| `/devices` | GET | DirectShow audio inputs and the selected one, as JSON |
| `/set-device` | POST | Saves `device` as the input |
| `/set-ffmpeg` | POST | Saves `args` as the FFmpeg output flags |
| `/logs` | GET | The last 200 log lines |
| `/ffmpeg-args` | GET | The current output flags |
| `/reset-config` | POST | Rewrites `config.json` with the defaults |

</details>

## Known issues

- **Slight audio artifacts on pre-2011 Apple devices**, due to pushing those damn things to their limits.
- **The FFmpeg Arguments box in Settings doesn't save.** The form posts to `/set-ffmpeg-raw`, but the server listens on `/set-ffmpeg`. Edit `config.json` instead.
- **Debug logs, the arguments box and Reset Config fail.** The `/logs`, `/ffmpeg-args` and `/reset-config` handlers are written as `(res)` instead of `(req, res)`. To reset, stop the server, delete `config.json` and start it again.
- **Capture only works on Windows for now.** Devices are listed through DirectShow. On any other system `/set-ffmpeg` picks `avfoundation` (macOS only), because `os.platform() === "darwin"||"linux"` is always true.

## Building the executables

```bash
npm run build
```

This runs [pkg](https://github.com/vercel/pkg) for Windows, Linux and macOS (Node.js 18, x64), then sets the icon on the Windows executable with rcedit. Pushing a tag like `v1.0.0` runs [`.github/workflows/release.yml`](.github/workflows/release.yml), which builds on Windows, Linux and macOS runners for a GitHub Release.

## Project layout

| Path | What it is |
|---|---|
| `server.js` | The server: FFmpeg, the stream, settings and log routes |
| `public/index.html` | The player page, iOS 6 style |
| `public/settings.html` | Input device, FFmpeg arguments, reset |
| `config.json` | Your input and FFmpeg flags |
| `START_SERVER.bat`, `start_server.sh` | Start the server with a double-click or from a shell |
| `favicon.ico` | The icon, also used for the Windows executable |
| `.github/workflows/release.yml` | Builds the executables when a `v*` tag is pushed |
| `preferred-device.txt` | Left over from an earlier version; the server doesn't read it |

<br>

<p align="center">Developed with ❤️ for old and iconic media players of the golden age.</p>
