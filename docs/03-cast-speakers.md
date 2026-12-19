# 3 · Google Cast speakers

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
- **Output only.** Phones can't cast *to* this server: they only cast to devices carrying Google-signed certificates. Apple devices can play to it with [AirPlay](02-airplay.md) instead.
- **Testing so far.** Tested against a simulated speaker on the same machine: its clock ran 150 ppm fast, it buffered 2 s before playing, its replies came with up to 30 ms of random delay, and its download stalled for 1.5 s mid-stream. It lined up within 3 s of starting and of the stall. Once it had learned the speaker's clock speed (about 30 s), it stayed within 2.5 ms of the browsers, and mostly within 1 ms. On real hardware it has since cast to Bagga, a Google Cast speaker pair, alongside a phone in Synced Mode, and played perfectly by ear, across a switch to AirPlay too. The pair buffered about 8 s before playing, which the server skipped to line up within 10 s of starting. In the first few minutes it then made a handful of 40–50 ms corrections.

---
Next: [4 · Run it yourself](04-setup.md)
