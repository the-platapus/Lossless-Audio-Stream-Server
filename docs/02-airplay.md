# 2 · AirPlay input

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

Things to know:

- **Encrypted like an AirPort Express.** Senders usually encrypt audio to the AirPort Express's key and check that the speaker can sign their challenge with it. The server carries that key, public since 2011 and used by every open-source AirPlay receiver (this copy comes from shairport-sync), so encrypted and unencrypted senders both work.
- **Firewall.** Senders must reach TCP 6161 and the server's UDP ports. On Windows, allow Node (or the executable) when asked. Discovery uses UDP 5353.
- **Original AirPlay, not AirPlay 2.** Senders can pick it as their one speaker, but not group it with other AirPlay 2 speakers.
- **44.1 kHz in.** AirPlay is always 44.1 kHz. If `sync.rate` is something else, Synced Mode resamples it with FFmpeg.
- **Testing so far.** Tested on Linux with PipeWire's AirPlay sender and with a test sender that sends a file untouched, both with and without encryption. Through the test sender, PCM and ALAC both arrived bit-exact, and played within 0.5 ms of when the sender asked. With 5% of packets dropped, every one was sent again and the audio stayed bit-exact. Pause and resume, sender volume, track names, a second sender taking over, and every chime, error chimes included, all worked. PipeWire's sync messages are a few ms uneven, so playback ran up to about 5 ms early for the first half-minute. An iPhone 13 has since played through it in Synced Mode to three listeners at once: a Galaxy S3 (stock firmware, Chrome), a OnePlus 8 (crDroid, Brave) and the server's own Linux laptop in a browser, with trims of -2 ms on the laptop and 0 ms on the OnePlus. They stayed in step by ear with no dropouts, and when the OnePlus slept (closing Brave) and woke again, it rejoined and caught back up by itself. It hasn't been tried on Windows yet.

## Status chimes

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

---
Next: [3 · Google Cast speakers](03-cast-speakers.md)
