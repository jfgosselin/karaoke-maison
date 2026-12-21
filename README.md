<img src="assets/icon.svg" width="64" height="64" alt="">

# Karaoke Maison

Turn the Spotify desktop app on a Mac into a home karaoke machine: a fullscreen karaoke
screen for any song, the singer's voice removed live, and your microphone with reverb
through the speakers.

Made for a family Christmas party: a laptop, a TV over HDMI, a microphone, Spotify.

## Features

- **Karaoke screen** inside Spotify (a [Spicetify](https://spicetify.app) extension):
  two lines of lyrics with a word-by-word colour wipe, a bouncing ball (or a goldendoodle
  in a Santa hat), a vintage 5-to-1 film countdown with beeps before each song.
- **Synced lyrics** from [lrc.red](https://lrc.red) (word timing), Spotify, or
  [LRCLIB](https://lrclib.net) (line timing).
- **Singer removed live** (`novocals.swift`): captures Spotify's sound, removes the voice
  with [Demucs](https://github.com/facebookresearch/demucs) on the Mac's GPU, and plays the
  music 7 s later. The karaoke screen starts each song early and shifts the lyrics to match.
- **Microphone with reverb** (`mic.swift`): any input (USB, Bluetooth), with Native
  Instruments Raum if installed, Apple's plate reverb otherwise.
- **Backgrounds**: themed photos from Pexels (or Unsplash), photos for words being sung,
  or the short looping video Spotify shows for some songs (Canvas).
- **One click start**: `karaoke.command`.

## Requirements

| What | Why | Install |
|---|---|---|
| macOS 14.2 or later, Apple Silicon | Capturing one app's sound (process taps); Demucs on the GPU | |
| Spotify desktop app | The music | [spotify.com/download](https://www.spotify.com/download) |
| Homebrew | Installs the tools below | [brew.sh](https://brew.sh) |
| Spicetify | Adds the karaoke screen to Spotify | `brew install spicetify-cli` |
| Xcode Command Line Tools | Runs `mic.swift` and `novocals.swift` | `xcode-select --install` |
| uv | Runs Demucs with Python 3.11, no setup | `brew install uv` |
| Node.js (optional) | Runs the tests | `brew install node` |
| Pexels API key (optional) | Themed photos | free at [pexels.com/api](https://www.pexels.com/api/) |
| Raum (optional) | Nicer reverb | free from Native Instruments |

The first run of `novocals.swift` downloads Demucs, PyTorch and the model (several hundred MB).

## Install

```sh
git clone <this repo> && cd <this repo>

# 1. Karaoke screen in Spotify
spicetify                                   # creates ~/.config/spicetify
ln -s "$PWD/karaoke.js" ~/.config/spicetify/Extensions/karaoke.js
spicetify config extensions karaoke.js
spicetify backup apply                      # restarts Spotify
```

If Spicetify says it succeeded but nothing changes, allow your terminal app in
System Settings > Privacy & Security > App Management, then run `spicetify backup apply` again.

Optional photo keys:

```sh
cp karaoke-keys.example.js ~/.config/spicetify/Extensions/karaoke-keys.js
chmod 600 ~/.config/spicetify/Extensions/karaoke-keys.js   # then put your key in it
spicetify config extensions karaoke-keys.js && spicetify apply
```

The keys stay in that file, outside this folder. `.gitignore` also ignores `karaoke-keys.js`.

## Use

1. Double-click `karaoke.command`. It stops any running copy, starts Spotify, opens the
   microphone in a second Terminal window and starts the voice removal.
2. When it says "Running", pick a song in Spotify and press **K**.

The first time, macOS asks to allow the microphone and system audio recording for Terminal.

Keys while the karaoke screen is open (full list in [CHEATSHEET.md](CHEATSHEET.md)):

| Key | Does |
|---|---|
| Space | Start now / play-pause |
| Left / Right | Restart song / next song |
| `[` / `]` | Lyrics 0.1 s earlier / later |
| V | Singer on / off |
| T | Next photo theme |
| I | Photos from the lyrics on / off |
| C | Spotify's looping video (Canvas) on / off |
| D | Ball / goldendoodle |
| Esc | Close |

Without `novocals.swift` running, the screen works with the original song.

## How it works

![Architecture: Spotify's sound goes through novocals.swift and Demucs to the speakers, 7 s later; the karaoke screen inside Spotify reads lyrics and photos and asks Demucs for the delay](assets/architecture.svg)

Green is the music path. The screen starts each song 7 s early, during its countdown, and shows the lyrics 7 s late, so they meet at the speakers. Without `novocals.swift`, the delay is 0 and Spotify plays the original song directly.

- `karaoke.js` runs inside Spotify. It reads the playback position on every screen frame
  and draws the lyrics. It asks `http://127.0.0.1:47800/delay` whether the voice removal is
  running, to start songs early and shift the lyrics by the same delay.
- `novocals.swift` captures only Spotify's main process (the countdown beeps come from
  another Spotify process, so they stay live), resamples to 44.1 kHz and pipes the audio
  to `demucs_stream.py`.
- `demucs_stream.py` runs the vocals model of `htdemucs_ft` on 7.8 s windows (3 s output,
  1.8 s look-ahead) and returns music = mix − vocals. It also serves the delay and the
  singer on/off switch on port 47800.

## Tests

```sh
node karaoke.test.js    # lyrics parsing, timing, lyric-photo word picking
```

## Troubleshooting

- **Karaoke button gone after a Spotify update**: `spicetify backup apply`.
  To stop Spotify updating during a party: `spicetify spotify-updates block`
  (undo with `spicetify spotify-updates unblock`).
- **"Port 47800 is busy"**: an old copy is still running: `pkill -f demucs_stream`.
- **Music stops after changing speakers or restarting Spotify**: start `karaoke.command` again.
- **Lyrics a little early or late**: `[` and `]` in the karaoke screen.
- **Feedback (howling)**: keep the singer behind the speakers and turn the reverb down.
  Don't send the microphone through a TV: TVs add delay.

## Credits

[Spicetify](https://spicetify.app) · [Demucs](https://github.com/facebookresearch/demucs) (Meta, MIT) ·
lyrics from [lrc.red](https://lrc.red), Spotify and [LRCLIB](https://lrclib.net) ·
photos from [Pexels](https://www.pexels.com), [Unsplash](https://unsplash.com) and
[Lorem Picsum](https://picsum.photos).

Not affiliated with or endorsed by Spotify. For personal, non-commercial use: lyrics and
photos belong to their owners.
