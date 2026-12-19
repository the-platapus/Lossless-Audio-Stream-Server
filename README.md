<div align="center">

<img src="favicon.ico" width="96" alt="Lossless Audio Stream Server icon">

# FFmpeg Lossless Audio Streaming Server

**Every speaker in the room, playing the same moment.**<br>
A tiny Node.js + FFmpeg server for your LAN that turns old iPods, phones, laptops and Google speakers into one lossless sound system.

[![Download](https://img.shields.io/badge/download-Releases-555555?logo=github&logoColor=white)](https://github.com/the-platapus/Lossless-Audio-Stream-Server/releases)
[![Node.js](https://img.shields.io/badge/Node.js-Express-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-required-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org)
[![Capture: Windows · macOS · Linux](https://img.shields.io/badge/capture-Windows%20·%20macOS%20·%20Linux-0078d4)](docs/04-setup.md#requirements)
[![CPUs: x64 · ARM · MIPS · more](https://img.shields.io/badge/CPUs-x64%20·%20ARM%20·%20MIPS%20·%20more-6e5494)](docs/05-platforms.md)

</div>

<br>

Most of us have a drawer full of devices that still play music fine: a 4th-gen iPod touch, an old Galaxy,
a phone with a cracked screen, a laptop, a Google Home. Each one on its own is a small speaker. Play the
same song on all of them and they echo off each other.

**Lossless Audio Stream Server** turns them into one sound system. Play something on your iPhone or your
computer, and every device on your network plays the same moment at the same time, lossless, close enough
that you hear one sound instead of an echo. The music stops coming from separate gadgets and fills the room.
It's built for old hardware first: if a device has a browser from the golden age, it can join.

## Features

- **Synced Mode.** Every browser on the page plays the same moment at the same time, in lossless 16-bit
  PCM. Clocks are lined up the way NTP does it, and drift is corrected without a sound.
- **AirPlay in.** The server shows up as an AirPlay speaker. Pick it on an iPhone, iPad or Mac, and
  whatever plays there goes to every listener, sample for sample.
- **Google Cast out.** Google Homes, Nest speakers, stereo pairs and groups join in step with the
  browsers, with nothing to install on the speaker.
- **Old hardware first.** An iOS 6-style page in plain ES5, written for Safari on a 4th-gen iPod touch.
  Chrome on Android 4.x joins Synced Mode too.
- **A 320 kbps AAC stream** for anything that can't do Synced Mode: a plain `<audio>` stream that even
  Symbian S60 and Belle phones play through a player app.
- **Status chimes.** A soft rising chord when a sender connects, a falling one when it leaves, and two
  low notes when something fails.
- **Pick the input in the browser.** Line in, mic or what the computer is playing, on Windows, macOS or
  Linux, chosen on the Settings page.
- **Nothing left running.** Each stream listener gets its own FFmpeg, stopped the moment they
  disconnect, and the shared capture stops when nobody's listening.
- **Runs almost anywhere.** Single executables for PCs and Macs, so there's no Node.js to install. ARM
  builds and other CPUs (MIPS, RISC-V and more) are experimental.

## Tested so far

What has actually played on real devices. Everything else has only passed the automated tests.

| | On real hardware | Result |
|---|---|---|
| ✅ | AirPlay from an iPhone 13 into Synced Mode | three listeners at once, in step by ear, no dropouts |
| ✅ | Synced Mode on a Galaxy S3 (stock Android 4.3, Chrome), a OnePlus 8 (crDroid, Brave) and a laptop's browser | in step; the OnePlus rejoined by itself after sleeping |
| ✅ | Google Cast to Bagga, a speaker pair | played perfectly alongside a phone, across a switch to AirPlay |
| ✅ | Status chimes | connect and disconnect, heard on the phones |
| ✅ | The server on an x86-64 Linux laptop | everything above |
| ⏳ | iPod touch 4G and other old iOS devices | not tried yet |
| ⏳ | The server on Windows with Synced Mode, Cast or AirPlay | not tried yet |
| ⏳ | A Mac or another iPhone as the AirPlay sender | not tried yet |
| ⏳ | A single Google speaker, and other Home and Nest models | not tried yet |
| ⏳ | ARM and other CPUs on real hardware | automated tests only |

## Read it in parts

| | |
|---|---|
| **1 · [Synced Mode](docs/01-synced-mode.md)** | every browser playing the same moment, and how it stays in step |
| **2 · [AirPlay input](docs/02-airplay.md)** | play from an iPhone, iPad or Mac to every listener, and the status chimes |
| **3 · [Google Cast speakers](docs/03-cast-speakers.md)** | Google Homes and Nest speakers, in step with the browsers |
| **4 · [Run it yourself](docs/04-setup.md)** | requirements, install, the normal stream, settings and routes |
| **5 · [Platforms and CPUs](docs/05-platforms.md)** | where it runs, from PCs to Raspberry Pis and routers, and what it needs |
| **6 · [Known issues](docs/06-known-issues.md)** | what's broken, and what hasn't been tried yet |
| **7 · [Development](docs/07-development.md)** | tests, building the executables, and the code layout |
| **[Contributing](CONTRIBUTING.md)** | for developers and testers |

## How it's built

```mermaid
flowchart LR
    airplay["iPhone / iPad / Mac<br/>AirPlay"] --> server["Node.js server"]
    capture["Line in / mic / what's playing<br/>FFmpeg"] --> server
    server -- "WebSocket, lossless PCM" --> browsers["Browsers in Synced Mode"]
    server -- "endless WAV" --> cast["Google Cast speakers"]
    server -- "AAC 320 kbps" --> stream["Any player on /stream"]
```

- **Node.js and Express** run the server, and **FFmpeg** captures and encodes. That's the whole list of
  dependencies.
- **Everything else is plain JavaScript written for this project:** the WebSocket server, the AirPlay
  receiver and its Apple Lossless decoder, the Google Cast client and the multicast DNS. There are no
  compiled modules, so it runs on any CPU Node.js does.
- **The pages are ES5 and Web Audio**, so a browser from 2010 can run them.
- **Single executables** are built with [@yao-pkg/pkg](https://github.com/yao-pkg/pkg).

## Feel free to contribute

Issues and pull requests are welcome, from bug fixes to whole features. The most useful help right now is
trying it on hardware it hasn't met yet: anything marked ⏳ above. See [Contributing](CONTRIBUTING.md) for
how to test, report and send changes.

<br>

<div align="center">
<sub>Code under <a href="LICENSE">GPL-3.0</a>. Developed with ❤️ for old and iconic media players of the golden age.</sub>
</div>
