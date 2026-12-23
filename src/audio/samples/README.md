# Recordings

Used by `PondAudio.ts`; when and how loudly they play is set in `POND_CONFIG.sound`. They come from the User's `thankyou` app (`Sound/`).

| File | From | Source | Licence |
| :--- | :--- | :--- | :--- |
| `temple-bell.mp3` | `668647__tec_studio__temple_bell_002.mp3`, unchanged | Freesound 668647, by tec_studio | **Not verified**: see <https://freesound.org/s/668647/> |
| `bamboo-fountain.mp3` | `fountain01.mp3` | Unknown | **Not verified** |
| `garden-birds.mp3` | `Chirping2.mp3` | Unknown | **Not verified** |

How the two others were made (mono, because each is placed left or right in the garden; the birds' recording has a loud hum below 250 Hz):

```bash
ffmpeg -i fountain01.mp3 -map_metadata -1 -af "aformat=channel_layouts=mono,volume=20dB" -c:a libmp3lame -b:a 96k bamboo-fountain.mp3
ffmpeg -i Chirping2.mp3 -map_metadata -1 -af "aformat=channel_layouts=mono,highpass=f=450:p=2,highpass=f=450:p=2,volume=12dB" -c:a libmp3lame -b:a 80k garden-birds.mp3
```

MP3, because every browser can decode it with `decodeAudioData()`.
