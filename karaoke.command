#!/bin/zsh
# One click: stops any copy already running, then starts Spotify, the mic with reverb
# (in its own Terminal window) and the music without the singer (in this window).
DIR="${0:A:h}"

echo "Stopping any karaoke programs already running..."
pkill -f "(mic|novocals)\.swift|demucs_stream\.py"
for i in {1..20}; do lsof -nP -iTCP:47800 -sTCP:LISTEN >/dev/null || break; sleep 0.5; done

if ! pgrep -xq Spotify; then echo "Starting Spotify..."; open -a Spotify; sleep 8; fi

osascript -e "tell application \"Terminal\" to do script \"swift '$DIR/mic.swift' 35 0.4\"" >/dev/null

echo "Starting the music without the singer (about 15 s)."
echo "When it says Running: in Spotify, pick a song and press K."
echo "To stop everything: close both Terminal windows (or Ctrl-C in each)."
exec swift "$DIR/novocals.swift"
