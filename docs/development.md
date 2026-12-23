# Development

[← Back to the README](../README.md)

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
- Every form on the Settings page posts to an address the server has, with the fields it reads.

`npm test` runs everything twice: once as usual, and once with the big-endian code forced on, so that code is checked even on a little-endian PC. [`.github/workflows/test.yml`](../.github/workflows/test.yml) runs the tests on every push:

- **Natively** on Linux (x64 and arm64), macOS (Apple Silicon) and Windows (x64 and Arm), and on Node.js 12, 18 and 20.
- **Under QEMU emulation** on armv7, mipsel, mips64el, riscv64, i386, ppc64le and s390x. s390x is big-endian, so it's the real test of the byte-order handling.

On some PCs, Node.js for mips64el crashes under QEMU before it runs anything. Setting `QEMU_RESERVED_VA=0x10000000000` fixes that; [`.github/mips-tests.sh`](../.github/mips-tests.sh) tries it when needed.

## Building the executables

```bash
npm install
npm run build                          # all of them
node scripts/build.js linux-arm64      # or just some: linux-x64, linux-arm64, linux-armv7,
                                       # macos-x64, macos-arm64, win-x64, win-arm64
```

This runs [@yao-pkg/pkg](https://github.com/yao-pkg/pkg), the maintained successor to vercel/pkg, into `dist/`. Every target builds on any system, since the JavaScript is stored as is rather than compiled for the target. Windows executables then get their icon and name with [resedit](https://www.npmjs.com/package/resedit-cli), which leaves pkg's payload intact. 32-bit ARM uses Node.js 22, the last version built for it; everything else uses Node.js 24.

Pushing a tag like `v1.0.0` runs [`.github/workflows/release.yml`](../.github/workflows/release.yml). It builds each executable on a matching machine where GitHub has one (armv7 is built on x64 and started under QEMU). It starts each one and checks it serves its pages (`node scripts/smoke.js <file>`), then publishes them as a GitHub Release. Run it by hand from the Actions tab to build without releasing.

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
| `README.md`, `docs/`, `CONTRIBUTING.md` | The project at a glance, the full guides it links to, and how to help |
| `test/` | The tests (`npm test`) and a minimal AirPlay sender they use |
| `scripts/build.js`, `scripts/smoke.js` | Build the executables; start one and check it answers |
| `.github/workflows/test.yml` | Runs the tests on every CPU on each push |
| `.github/workflows/release.yml` | Builds, checks and publishes the executables when a `v*` tag is pushed |
| `preferred-device.txt` | Left over from an earlier version; the server doesn't read it |
