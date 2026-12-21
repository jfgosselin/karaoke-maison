# Live singer removal, started by novocals.swift. Reads 44.1 kHz stereo float32 (interleaved)
# on stdin and writes the same music without the singer on stdout, in 3 s chunks, after
# writing b"RDY!" once the model is loaded. Answers http://127.0.0.1:47800/delay with the
# delay in ms, so the karaoke screen can shift the lyrics and start the song early.
# http://127.0.0.1:47800/voice switches the singer back on or off (heard DELAY later).
# Usage: python demucs_stream.py <delay seconds>   (run through uv, see novocals.swift)
import http.server
import sys
import threading

import numpy as np
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

SR = 44100
# Each step runs the model on one 7.8 s window (its training length):
# BEFORE of past music for context, the CHUNK to output, XF to crossfade, AFTER of lookahead.
W, CHUNK, XF, AFTER = 343980, 3 * SR, SR // 10, int(1.8 * SR)
BEFORE = W - CHUNK - XF - AFTER
delay_ms = int(float(sys.argv[1]) * 1000)
remove = True  # False: play the original song, to check the lyrics timing


def serve_delay():
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            global remove
            if self.path == "/voice":
                remove = not remove
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()
            self.wfile.write((str(delay_ms) if self.path != "/voice" else "off" if remove else "on").encode())

        def log_message(self, *a):
            pass

    try:
        srv = http.server.HTTPServer(("127.0.0.1", 47800), H)
    except OSError:
        sys.exit("Port 47800 is busy: is novocals already running?")
    threading.Thread(target=srv.serve_forever, daemon=True).start()


# The fine-tuned Demucs is four models, one per instrument; only the vocals one is needed:
# music = mix - vocals.
bag = get_model("htdemucs_ft")
voc = bag.sources.index("vocals")
model = next(m for m, w in zip(bag.models, bag.weights) if w[voc] > 0).eval()
dev = "mps" if torch.backends.mps.is_available() else "cpu"
model.to(dev)


def music(window):  # (2, W) -> (2, W)
    ref = window.mean(0)
    mean, std = ref.mean(), max(ref.std(), 1e-2)
    x = torch.from_numpy((window - mean) / std)[None]
    with torch.no_grad():
        v = apply_model(model, x, split=False, shifts=0, device=dev)[0, model.sources.index("vocals")]
    return window - (v.cpu().numpy() * std + mean) if remove else window


music(np.zeros((2, W), np.float32))  # first run compiles for the GPU
serve_delay()

pending, cond, ended = bytearray(), threading.Condition(), False


def reader():
    global ended
    while b := sys.stdin.buffer.read1(1 << 16):
        with cond:
            pending.extend(b)
            cond.notify()
    with cond:
        ended = True
        cond.notify()


def main():
    out = sys.stdout.buffer
    out.write(b"RDY!")
    out.flush()
    threading.Thread(target=reader, daemon=True).start()
    x = np.zeros((2, BEFORE), np.float32)  # input from (next chunk start - BEFORE) on
    fade = np.linspace(0, 1, XF, dtype=np.float32)
    tail = np.zeros((2, XF), np.float32)
    while True:
        with cond:
            while not ended and x.shape[1] + len(pending) // 8 < W:
                cond.wait()
            n = len(pending) // 8 * 8
            new = np.frombuffer(bytes(pending[:n]), np.float32).reshape(-1, 2).T
            del pending[:n]
        x = np.concatenate([x, new], 1)
        if x.shape[1] < W:
            return  # stdin closed: novocals stopped
        seg = music(x[:, :W])[:, BEFORE:BEFORE + CHUNK + XF]
        seg[:, :XF] = tail * (1 - fade) + seg[:, :XF] * fade
        tail = seg[:, CHUNK:].copy()
        out.write(np.ascontiguousarray(seg[:, :CHUNK].T).tobytes())
        out.flush()
        x = x[:, CHUNK:]


main()
