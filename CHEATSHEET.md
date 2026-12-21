# Home Karaoke cheatsheet

## Start

1. Double-click `karaoke.command`, or start the two programs by hand:
   Terminal 1, the microphone with reverb: `swift mic.swift 35 0.4`
   (reverb 0-100, voice volume 0-2)
   Terminal 2, the music without the singer: `swift novocals.swift`
   (wait for "Running", about 15 s)
2. In Spotify, pick a song, then press **K** (or click the **Karaoke** microphone button at the top).

Stop either program with **Ctrl-C**. Without novocals, the karaoke screen still works with the original song.

## Keys (karaoke screen open)

| Key | Does |
|---|---|
| Space | During the countdown: start now. During the song: play / pause |
| Right arrow | Next song (it gets its own countdown) |
| Left arrow | Restart this song from the beginning (with the countdown) |
| `[` | Lyrics 0.1 s earlier |
| `]` | Lyrics 0.1 s later |
| V | Singer on / off (with novocals only, heard about 7 s later) |
| D | Red ball / goldendoodle |
| I | Photos from the lyrics on / off: about every 12 s, a photo for a word being sung (shown as « word » next to the credit) |
| C | Spotify's short looping video (Canvas) on / off, when the song has one; photos otherwise |
| T | Next photo theme: christmas + winter landscape (mixed), christmas lights, winter landscape, winter snow, fireplace, city lights night |
| Esc | Close the karaoke screen |
| K | Open the karaoke screen (when it is closed, not while typing in search) |

The lyrics offset, the ball/goldendoodle choice and the theme are remembered.

Photos come from Pexels, 30 at a time (Unsplash is switched off in karaoke.js, ready to turn back on).
Without the key: random photos from picsum.photos.

## On screen

- "Word timing: exact": words light up on time. "Line timing only": words are estimated.
- "No lyrics found. Sing it your way!": no synced lyrics exist for that song.

## With novocals running

- Pause, skip and the end of a song are heard about 7 s late.
- Changing the speakers stops novocals: start it again.
- "Port 47800 is busy": run `pkill -f demucs_stream`, then start novocals again.

## If something breaks

- Spotify updated itself and the Karaoke button is gone: `spicetify backup apply`
- After the holidays, let Spotify update again: `spicetify spotify-updates unblock`
