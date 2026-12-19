<div align="center">

<img src="favicon.ico" width="96" alt="Lossless Audio Stream Server icon">

# FFmpeg Lossless Audio Streaming Server

**Every speaker in the room, playing the same moment.**<br>
A tiny Node.js + FFmpeg server for your LAN that turns old iPods, phones, laptops and Google speakers into one lossless sound system.

[![Download](https://img.shields.io/badge/download-Releases-555555?logo=github&logoColor=white)](https://github.com/the-platapus/Lossless-Audio-Stream-Server/releases)
[![Node.js](https://img.shields.io/badge/Node.js-Express-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-required-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org)
[![Capture: Windows · macOS · Linux](https://img.shields.io/badge/capture-Windows%20·%20macOS%20·%20Linux-0078d4)](docs/setup.md#requirements)
[![CPUs: x64 · ARM · MIPS · more](https://img.shields.io/badge/CPUs-x64%20·%20ARM%20·%20MIPS%20·%20more-6e5494)](docs/platforms.md)

[Setup](docs/setup.md) · [Synced Mode](docs/synced-mode.md) · [AirPlay](docs/airplay.md) · [Cast speakers](docs/cast-speakers.md) · [Platforms](docs/platforms.md) · [Known issues](docs/known-issues.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md)

</div>

## The goal

Most of us have a drawer full of devices that still play music fine: a 4th-gen iPod touch, an old Galaxy, a phone with a cracked screen, a laptop, a Google Home. Each one on its own is a small speaker. Play the same song on all of them and they echo off each other.

This server turns them into one sound system. Play something on your iPhone or your computer, and every device on your network plays the same moment at the same time, lossless, close enough that you hear one sound instead of an echo. The music stops coming from separate gadgets and fills the room.

It's built for old hardware first: if a device has a browser from the golden age, it can join.

## Features

<table>
<tr>
<td width="33%" valign="top">🔗 <b><a href="docs/synced-mode.md">Synced Mode</a></b><br>Every browser on the page plays the same moment at the same time, in lossless 16-bit PCM. Clocks are lined up the way NTP does it, and drift is corrected without a sound.</td>
<td width="33%" valign="top">📲 <b><a href="docs/airplay.md">AirPlay in</a></b><br>The server shows up as an AirPlay speaker. Pick it on an iPhone, iPad or Mac, and whatever plays there goes to every listener, sample for sample.</td>
<td width="33%" valign="top">📡 <b><a href="docs/cast-speakers.md">Google Cast out</a></b><br>Google Homes, Nest speakers, stereo pairs and groups join in step with the browsers. Nothing to install on the speaker.</td>
</tr>
<tr>
<td valign="top">📻 <b><a href="docs/synced-mode.md#devices">Old hardware first</a></b><br>An iOS 6-style page in plain ES5, written for Safari on a 4th-gen iPod touch. Chrome on Android 4.x joins Synced Mode too.</td>
<td valign="top">🎧 <b><a href="docs/setup.md#how-the-normal-stream-works">320 kbps AAC stream</a></b><br>For anything that can't do Synced Mode, a plain <code>&lt;audio&gt;</code> stream. Even Symbian S60 and Belle phones play it through a player app.</td>
<td valign="top">🔔 <b><a href="docs/airplay.md#status-chimes">Status chimes</a></b><br>A soft rising chord when a sender connects, a falling one when it leaves, and two low notes when something fails.</td>
</tr>
<tr>
<td valign="top">🎛️ <b><a href="docs/setup.md#settings-and-configjson">Pick the input in the browser</a></b><br>Line in, mic or what the computer is playing, on Windows, macOS or Linux, chosen on the Settings page.</td>
<td valign="top">🔌 <b>Nothing left running</b><br>Each stream listener gets its own FFmpeg, stopped the moment they disconnect, and the shared capture stops when nobody's listening.</td>
<td valign="top">📦 <b><a href="docs/platforms.md">Runs almost anywhere</a></b><br>Single executables for PCs and Macs, so there's no Node.js to install. ARM builds and other CPUs (MIPS, RISC-V and more) are experimental.</td>
</tr>
</table>

## How it's built

```mermaid
flowchart LR
    airplay["iPhone / iPad / Mac<br/>AirPlay"] --> server["Node.js server"]
    capture["Line in / mic / what's playing<br/>FFmpeg"] --> server
    server -- "WebSocket, lossless PCM" --> browsers["Browsers in Synced Mode"]
    server -- "endless WAV" --> cast["Google Cast speakers"]
    server -- "AAC 320 kbps" --> stream["Any player on /stream"]
```

- **Node.js and Express** run the server, and **FFmpeg** captures and encodes. That's the whole list of dependencies.
- **Everything else is plain JavaScript written for this project:** the WebSocket server, the AirPlay receiver and its Apple Lossless decoder, the Google Cast client and the multicast DNS. There are no compiled modules, so it runs on any CPU Node.js does.
- **The pages are ES5 and Web Audio**, so a browser from 2010 can run them.
- **Single executables** are built with [@yao-pkg/pkg](https://github.com/yao-pkg/pkg).

The code layout, tests and build steps are in [Development](docs/development.md).

## Feel free to contribute

Issues and pull requests are welcome, from bug fixes to whole features. The most useful help right now is trying it on hardware it hasn't met yet: a real iPod touch, Windows, a Mac as an AirPlay sender, a Raspberry Pi or other ARM board, a single Google speaker. [Known issues](docs/known-issues.md) lists what's untested; open an issue with what you find.

Before a pull request, run `npm test`. Keep the pages in ES5 so old browsers still load them, and the server free of compiled modules so it still runs on every CPU. [Contributing](CONTRIBUTING.md) has the rest: how to report what you find, and what to check before sending changes.

Licensed under the [GNU GPL v3](LICENSE).

<br>

<p align="center">Developed with ❤️ for old and iconic media players of the golden age.</p>
