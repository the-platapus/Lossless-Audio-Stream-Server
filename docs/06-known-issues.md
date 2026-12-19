# 6 · Known issues

- **Slight audio artifacts on pre-2011 Apple devices**, due to pushing those damn things to their limits.
- **The FFmpeg Arguments box in Settings doesn't save.** The form posts to `/set-ffmpeg-raw`, but the server listens on `/set-ffmpeg`. Edit `config.json` instead.
- **Synced mode stops when an iPhone or iPod locks.** iOS suspends Web Audio when the screen turns off, so keep the screen on. iPhones also mute Web Audio in silent mode. The normal stream keeps playing in both cases.
- **Synced mode opens the input a second time** while someone is also on `/stream`. Not tested on DirectShow yet.
- **AirPlay has only been tried with one iPhone so far**, an iPhone 13, playing to up to three listeners at once. Macs and other iPhones haven't been tried yet.
- **Cast has only been tried on one real speaker pair so far**, Bagga. Single speakers and other Google Home and Nest models haven't been tried yet.
- **CPUs other than x86-64 are experimental.** They pass the automated tests, but none has been used for real yet. See [Platforms and CPUs](05-platforms.md).
- **Capture on macOS and Windows on Arm hasn't been tried on real hardware yet.** Listing devices and naming them for FFmpeg follow FFmpeg's documented output; Linux capture (PulseAudio and ALSA) has been tried.

---
Next: [7 · Development](07-development.md)
