# 1 · Synced Mode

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

## Devices

| Device | Synced mode |
|---|---|
| iPod touch 4G, iOS 6 and newer (Safari) | Yes. Set the latency trim once. |
| iOS 5 and older | No Web Audio. Use the normal stream. |
| Chrome on Android 4.x and newer | Yes. Set the latency trim once; old Android adds a lot of output delay. |
| Android stock browser (4.3 and older), Symbian | No. Use the normal stream. |
| Current Chrome, Firefox, Edge | Yes. Output delay is measured automatically. |

The old-device rows follow from what those browsers support, and the old-device code path was tested in desktop Chrome with `legacy=1`. On real hardware, a Galaxy S3 (stock Android 4.3, Chrome) has played in step with a OnePlus 8 (crDroid, Brave) and a Linux laptop's browser. The iPod rows haven't been tried on the real hardware yet.

**Don't listen on the server computer while it captures its own sound output.** If the input is that computer's output (a PulseAudio/PipeWire monitor, Stereo Mix, BlackHole), a browser on the same computer playing the stream feeds it straight back into the input, so every sound, chimes included, repeats forever. With AirPlay as the input that's fine, but when the sender stops, the server falls back to the capture input and the loop starts.

## Latency trim

Old browsers can't tell how long audio takes to leave the speaker, so each device has a **latency trim**, saved on that device. Turn on **Click test**: every device ticks once a second at the same moment. Raise the trim on a device that ticks late, lower it on one that ticks early, until the ticks land together. Steps of 5 ms or more realign at once.

## Settings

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

---
Next: [2 · AirPlay input](02-airplay.md)
