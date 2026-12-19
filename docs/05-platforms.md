# 5 · Platforms and CPUs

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

## How much it needs

- **Memory.** About 75 MB for the server itself (Node.js 24 on x64), plus a few MB per FFmpeg. A 128 MB router is too tight for Node.js; 256 MB and up is fine.
- **AirPlay.** Decoding Apple Lossless takes about 1% of one core of an Intel i5-8265U laptop (89× faster than real time).
- **Synced Mode and Cast speakers.** One capture shared by every listener, sent as plain PCM: little CPU per listener, about 1.4 Mbit/s of network each.
- **`/stream`** is the heavy part: each listener gets its own FFmpeg encoding AAC at 320 kbps, which takes about 15% of one i5-8265U core. Expect several times that per listener on a Raspberry Pi 3 or 4 (an estimate; not measured yet), and on a Pi Zero or a router not even one stream in real time. There, use Synced Mode, Cast speakers, or a lower `-b:a` in `config.json`.

---
Next: [6 · Known issues](06-known-issues.md)
