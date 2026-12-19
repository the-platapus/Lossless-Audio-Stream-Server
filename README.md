<div align="center">

<img src="favicon.ico" width="96" alt="Lossless Audio Stream Server icon">

# FFmpeg Lossless Audio Streaming Server

**Synchronized, lossless audio across every device on your local network.**<br>
A lightweight Node.js and FFmpeg server that plays one source on browsers, phones, legacy media players and Google Cast speakers at once.

[![Download](https://img.shields.io/badge/download-Releases-555555?logo=github&logoColor=white)](https://github.com/the-platapus/Lossless-Audio-Stream-Server/releases)
[![Node.js](https://img.shields.io/badge/Node.js-Express-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-required-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org)
[![Capture: Windows · macOS · Linux](https://img.shields.io/badge/capture-Windows%20·%20macOS%20·%20Linux-0078d4)](docs/setup.md#requirements)
[![CPUs: x64 · ARM · MIPS · more](https://img.shields.io/badge/CPUs-x64%20·%20ARM%20·%20MIPS%20·%20more-6e5494)](docs/platforms.md)

[Setup](docs/setup.md) · [Synced Mode](docs/synced-mode.md) · [AirPlay](docs/airplay.md) · [Cast speakers](docs/cast-speakers.md) · [Platforms](docs/platforms.md) · [Known issues](docs/known-issues.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md)

</div>

## Overview

Multi-room audio usually means buying matching speakers from a single vendor. This project takes the opposite approach: any device on the local network that has a web browser, or that speaks AirPlay or Google Cast, becomes part of one synchronized sound system.

Audio from the computer's input, or from an iPhone, iPad or Mac over AirPlay, is sent losslessly to every listener and scheduled against a shared clock, so all devices play in step. Legacy hardware is a first-class target: the browser client is written for Safari on iOS 6 and Chrome on Android 4.x, and a standard AAC stream covers devices without Web Audio.

## Features

- **[Synced Mode](docs/synced-mode.md).** Lossless 16-bit PCM over WebSocket, scheduled with Web Audio. Each client estimates its clock offset from the fastest round trips, as NTP does, and corrects drift by resampling within ±0.1%, which is inaudible.
- **[AirPlay receiver](docs/airplay.md).** The server appears as an AirPlay speaker to iPhone, iPad and Mac. Apple Lossless is decoded bit-exact, encrypted senders are supported, lost packets are requested again, and the sender's timing is kept so video stays in sync.
- **[Google Cast output](docs/cast-speakers.md).** Google Home and Nest speakers, stereo pairs and groups play in sync with the browser clients through each speaker's built-in media player. No app or developer registration is needed.
- **[Legacy device support](docs/synced-mode.md#devices).** ES5 pages with an iOS 6-style interface, designed for the 4th-generation iPod touch and early Android phones.
- **[AAC stream](docs/setup.md#how-the-normal-stream-works).** 320 kbps AAC over HTTP for any `<audio>` player, including Symbian S60 and Belle through a third-party player app.
- **[Status chimes](docs/airplay.md#status-chimes).** Short audio cues mixed into the synchronized stream when an AirPlay sender connects or disconnects, and when an error occurs.
- **[Input selection](docs/setup.md#settings-and-configjson).** Capture through DirectShow, AVFoundation, PulseAudio/PipeWire or ALSA, chosen from the web settings page.
- **Resource management.** Each stream listener gets its own FFmpeg encoder, stopped when they disconnect; the shared capture stops when no listeners remain.
- **[Portability](docs/platforms.md).** No native modules. Prebuilt single executables for x64 on Windows, macOS and Linux. ARM builds and other architectures (MIPS, RISC-V, POWER, s390x) are experimental.

## Architecture

```mermaid
flowchart LR
    airplay["iPhone / iPad / Mac<br/>AirPlay"] --> server["Node.js server"]
    capture["Line in / mic / system audio<br/>FFmpeg"] --> server
    server -- "WebSocket, lossless PCM" --> browsers["Browsers in Synced Mode"]
    server -- "continuous WAV" --> cast["Google Cast speakers"]
    server -- "AAC 320 kbps" --> stream["Any player on /stream"]
```

- **Runtime.** Node.js with Express; FFmpeg handles capture and encoding. These are the only runtime dependencies.
- **Protocols.** Implemented in plain JavaScript for this project: WebSocket, AirPlay (RAOP over RTSP and RTP), an Apple Lossless decoder ported from Apple's reference implementation, Google Cast v2, and multicast DNS.
- **Client.** ES5 and the Web Audio API, compatible back to Safari on iOS 6.
- **Packaging.** Single executables built with [@yao-pkg/pkg](https://github.com/yao-pkg/pkg).

Code layout, tests and build steps are covered in [Development](docs/development.md).

## Contributing

Contributions are welcome, from bug fixes to new features and test reports. Testing on hardware that hasn't been verified yet is especially valuable: an original iPod touch, a Windows host, a Mac as an AirPlay sender, an ARM single-board computer, or a single Google Cast speaker. [Known issues](docs/known-issues.md) lists what is still untested.

Before opening a pull request, run `npm test`. Client code must stay ES5, and the server must not depend on native modules. [CONTRIBUTING.md](CONTRIBUTING.md) has the full checklist and reporting guidelines.

Licensed under the [GNU GPL v3](LICENSE).

<br>

<p align="center"><sub>Built for the iconic media players of the golden age, and everything since.</sub></p>
