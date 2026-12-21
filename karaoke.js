// Home Karaoke: a Spicetify extension that shows a fullscreen karaoke screen for the
// current Spotify track. Two lines of lyrics, word-by-word color wipe, hopping goldendoodle,
// title card, countdown dots and slowly moving background photos.
// Opening the screen or changing song waits at 0:00 behind a film countdown from 5, then starts.
// K (screen closed) opens it. Keys while open: Esc close, Space start now or play/pause, Right next song, Left restart song, [ and ] lyric offset -/+100 ms,
// V singer on/off (only with novocals.swift running),
// D switch between the ball and the goldendoodle, T next photo theme, I photos from the lyrics on/off, C Spotify's looping video (Canvas) on/off.

const HKCore = (() => {
  const GAP_MS = 5000; // a gap longer than this between lines is an instrumental break
  const COUNTDOWN_MS = 4000;

  // "[01:02.34]text" -> [{ start: 62340, text }]; one line may carry several time tags.
  function parseLRC(lrc) {
    const out = [];
    for (const row of (lrc || "").split(/\r?\n/)) {
      const tags = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      if (!tags.length) continue;
      const text = row.replace(/\[[^\]]*\]/g, "").trim();
      for (const m of tags) out.push({ start: Math.round((+m[1] * 60 + +m[2]) * 1000), text });
    }
    return out.sort((a, b) => a.start - b.start);
  }

  // lrc.red "Lyricsfile" YAML -> [{ start, end, text, words: [{ start, end, text }] }].
  // Reads only the lines/words keys; word texts keep their trailing space ("Christ", "mas ").
  function parseLyricsfile(yaml) {
    const lines = [];
    const unquote = (v) => (v[0] === '"' ? JSON.parse(v) : v[0] === "'" ? v.slice(1, -1).replace(/''/g, "'") : v);
    let inLines = false, cur = null;
    for (const row of (yaml || "").split(/\r?\n/)) {
      if (/^\S/.test(row)) { inLines = row.startsWith("lines:"); continue; }
      const m = inLines && row.match(/^( *)(- )?(text|start_ms|end_ms): *(.*)$/);
      if (!m) continue;
      if (m[2]) {
        cur = { text: "" };
        if (m[1].length < 4) lines.push(Object.assign(cur, { words: [] }));
        else lines[lines.length - 1]?.words.push(cur);
      }
      if (m[3] === "text") cur.text = unquote(m[4].trim());
      else cur[m[3] === "start_ms" ? "start" : "end"] = +m[4];
    }
    return lines;
  }

  // Pick the lrc.red search hit for this recording: same artist, same length (±5 s), same title.
  function pickHit(hits, title, artist, durMs) {
    const norm = (x) => (x || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const t = norm(title), a = norm(artist);
    const ok = (hits || []).filter((h) => h.isrc && Math.abs(h.duration * 1000 - durMs) <= 5000 && norm(h.artist).includes(a));
    return ok.find((h) => norm(h.title) === t) || ok.find((h) => norm(h.title).startsWith(t) || t.startsWith(norm(h.title))) || null;
  }

  // Raw timed lines -> sung lines with an end time and per-word timing.
  // Real word timing (lrc.red) is used when present; otherwise words get time in
  // proportion to their length, which drifts on held notes.
  function buildLines(raw, durationMs) {
    const lines = [];
    raw.forEach((l, i) => {
      const text = (l.text || "").replace(/♪/g, "").trim();
      if (!text) return;
      const next = raw[i + 1] ? raw[i + 1].start : durationMs || l.start + 8000;
      if (l.words?.length) {
        const words = l.words.map((w, k) => ({ text: w.text, start: w.start, end: w.end ?? l.words[k + 1]?.start ?? l.end ?? next }));
        lines.push({ start: l.start, end: Math.max(l.end ?? 0, words[words.length - 1].end), text, words });
        return;
      }
      // Singers finish the words early and breathe before the next line, so use at most 85%
      // of the gap; spreading words over the whole gap made the animation run behind the voice.
      const end = l.start + Math.min((next - l.start) * 0.85, Math.max(1000, text.length * 90 + 400));
      const parts = text.split(/\s+/);
      const total = parts.reduce((s, w) => s + w.length + 1, 0);
      let t = l.start;
      const words = parts.map((w, k) => {
        const d = ((w.length + 1) / total) * (end - l.start);
        const word = { text: k < parts.length - 1 ? w + " " : w, start: t, end: t + d };
        t += d;
        return word;
      });
      lines.push({ start: l.start, end, text, words });
    });
    return lines;
  }

  // What to show at time t (ms).
  function locate(lines, t) {
    if (!lines.length) return { mode: "nolyrics" };
    let cur = -1;
    while (cur + 1 < lines.length && lines[cur + 1].start <= t) cur++;
    const line = lines[cur];
    if (line && t < line.end) {
      let w = line.words.findIndex((x) => t < x.end);
      if (w === -1) w = line.words.length - 1;
      const word = line.words[w];
      const frac = Math.min(1, Math.max(0, (t - word.start) / (word.end - word.start || 1)));
      return { mode: "sing", base: cur, word: w, frac };
    }
    const next = lines[cur + 1];
    if (!next) return { mode: t > line.end + 2000 ? "end" : "done", base: cur };
    const left = next.start - t;
    const longGap = cur === -1 || next.start - line.end > GAP_MS;
    if (!longGap) return { mode: "between", base: cur, frac: (t - line.end) / (next.start - line.end) };
    if (left > COUNTDOWN_MS) return { mode: cur === -1 ? "title" : "break", base: cur + 1 };
    return { mode: "countdown", base: cur + 1, dots: Math.ceil(left / 1000), frac: 1 - (left % 1000) / 1000 };
  }

  // Words to illustrate with photos: at most one every `every` ms, the longest meaningful word of
  // the line being sung, each word once per song. Language (for the photo search) guessed per line.
  const FR = new Set("le la les un une des du de et je tu il elle on nous vous ils est suis pas que qui dans pour avec sur mon ma mes ton ta tes son sa ses ce cette au aux mais comme".split(" "));
  const EN = new Set("the a an and i you he she we they is am are not that this with for on in my your his her our to of it me be do".split(" "));
  const STOP = new Set(("that this with have from your they what when will just like know want baby yeah gonna wanna there their been were would could should about "
    + "into only then than them some more over every never always ever still because make made come back down cause around through these those where which while "
    + "being does doing done going feel need tell said says take give much many very really thing things nothing something anything everything again away here "
    + "oooh ohhh aaah yeah pour avec dans elle elles nous vous mais comme tout tous toute toutes plus moins sans sous être avoir fait faire suis sont était cette "
    + "quand alors encore jamais toujours rien bien très aussi même entre leur leurs notre votre mieux peut veux veut faut dire donc ceux celle celui voilà ainsi "
    + "parce pourquoi chaque autre autres avant après depuis vais vas allez était j'ai c'est "
    + "voudrais voudrait pourrais pourrait aimerais serais serait aurais aurait ferais devrais savais pensais croyais disais voulais "
    + "wanted thought tonight's").split(" "));
  function pickKeywords(lines, every = 12000) {
    const out = [], used = new Set();
    let last = -Infinity;
    for (const l of lines) {
      if (l.start - last < every) continue;
      const words = (l.text ?? l.words.map((w) => w.text).join("")).toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
      const lang = words.filter((w) => FR.has(w)).length > words.filter((w) => EN.has(w)).length ? "fr-FR" : "en-US";
      const best = words.filter((w) => w.length >= 4 && !STOP.has(w) && !used.has(w)).sort((a, b) => b.length - a.length)[0];
      if (!best) continue;
      used.add(best); last = l.start;
      out.push({ at: l.start, q: best, lang });
    }
    return out;
  }

  return { parseLRC, parseLyricsfile, pickHit, buildLines, locate, pickKeywords };
})();

if (typeof module !== "undefined") module.exports = HKCore;
else (function boot() {
  if (!window.Spicetify?.Player?.data || !Spicetify.Topbar || !Spicetify.CosmosAsync) return setTimeout(boot, 300);
  homeKaraoke();
})();

function homeKaraoke() {
  const { parseLRC, parseLyricsfile, pickHit, buildLines, locate, pickKeywords } = HKCore;
  const css = `
  #hk{position:fixed;inset:0;z-index:99999;background:#000;overflow:hidden;cursor:none;
    font-family:"Arial Rounded MT Bold","Helvetica Neue",Arial,sans-serif;color:#fff}
  #hk .bg{position:absolute;inset:-4%;background:center/cover no-repeat;opacity:0;transition:opacity 2.5s}
  #hk .bg.on{opacity:1;animation:hkpan 18s linear forwards}
  #hk .bg.on.alt{animation-name:hkpan2}
  @keyframes hkpan{from{transform:scale(1) translate(0,0)}to{transform:scale(1.15) translate(-3%,-2%)}}
  @keyframes hkpan2{from{transform:scale(1.15) translate(3%,0)}to{transform:scale(1) translate(0,2%)}}
  #hk .cv{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0;transition:opacity 1s}
  #hk .cv.blur{object-fit:cover;filter:blur(40px) brightness(.6);transform:scale(1.1)}
  #hk.canvas .cv{opacity:1}
  #hk.canvas .credit{opacity:0}
  #hk .shade{position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 40%,rgba(0,0,0,.65)),
    linear-gradient(rgba(0,0,0,.15) 30%,rgba(0,0,15,.85) 62%)}
  #hk .info{position:absolute;top:3vh;left:3vw;font-size:2vw;text-shadow:0 2px 6px #000;opacity:.9}
  #hk .credit{position:absolute;bottom:2vh;right:2vw;font-size:.9vw;opacity:.6;text-shadow:0 1px 4px #000}
  #hk .toast{position:absolute;top:3vh;right:3vw;font-size:1.8vw;text-shadow:0 2px 6px #000;transition:opacity .4s}
  #hk .card{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
    text-align:center;transition:opacity .8s;padding:0 6vw}
  #hk .card .t{font-size:7vw;color:#ffe14a;-webkit-text-stroke:.25vw #7a1f00;paint-order:stroke fill;
    text-shadow:0 .5vw 1.5vw rgba(0,0,0,.7);line-height:1.1}
  #hk .card .a{font-size:3.8vw;margin-top:2vh;-webkit-text-stroke:.15vw #0b1f6b;paint-order:stroke fill}
  #hk .slot{position:absolute;left:0;right:0;text-align:center;white-space:nowrap;transition:opacity .4s}
  #hk .slot0{top:58vh}#hk .slot1{top:73vh}
  #hk .ln{position:relative;display:inline-block;word-spacing:.12em;font-size:5.6vw;line-height:1.2}
  #hk .base{color:#fff;-webkit-text-stroke:.22vw #0b1f6b;paint-order:stroke fill}
  #hk .fill{position:absolute;inset:0;color:#ffd21f;-webkit-text-stroke:.22vw #8a1500;paint-order:stroke fill;
    text-shadow:0 0 1.2vw rgba(255,140,0,.6)}
  #hk .ball{position:absolute;left:0;top:0;will-change:transform;width:2.6vw;height:2.6vw;margin:-1.3vw 0 0 -1.3vw;
    border-radius:50%;background:radial-gradient(circle at 35% 30%,#fff 0 12%,#ff6b6b 30%,#d1001c 70%,#6d0010);
    box-shadow:0 0 1.5vw rgba(255,60,60,.8)}
  #hk .ball svg{display:none}
  #hk .ball.dog{width:8.5vw;height:9.35vw;margin:-8vw 0 0 -4.25vw;transform-origin:50% 100%;border-radius:0;
    background:none;box-shadow:none}
  #hk .ball.dog svg{display:block}
  #hk .leader{position:absolute;inset:0;z-index:5;display:none;overflow:hidden;color:#111;
    background:radial-gradient(ellipse at center,#c4c4c4 0,#939393 55%,#343434 100%)}
  #hk .leader.on{display:block}
  #hk .leader::after{content:"";position:absolute;inset:0;background:#000;opacity:0;animation:hkflick .14s steps(1) infinite}
  @keyframes hkflick{50%{opacity:.08}}
  #hk .leader .grain{position:absolute;inset:-20%;opacity:.5;animation:hkgrain .4s steps(1) infinite;
    background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='300'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .7 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")}
  @keyframes hkgrain{25%{transform:translate(-5%,3%)}50%{transform:translate(4%,-6%)}75%{transform:translate(-3%,-4%)}}
  #hk .leader .scr{position:absolute;inset:0 -10%;animation:hkscr .9s steps(1) infinite;background:
    linear-gradient(90deg,transparent 23%,rgba(255,255,255,.22) 23% 23.08%,transparent 23.08% 61%,rgba(0,0,0,.3) 61% 61.07%,
    transparent 61.07% 84%,rgba(255,255,255,.15) 84% 84.05%,transparent 84.05%)}
  @keyframes hkscr{33%{transform:translateX(-6%)}66%{transform:translateX(5%)}}
  #hk .leader .h{position:absolute;left:0;right:0;top:50%;height:.3vw;margin-top:-.15vw;background:#111}
  #hk .leader .v{position:absolute;top:0;bottom:0;left:50%;width:.3vw;margin-left:-.15vw;background:#111}
  #hk .leader .ring{position:absolute;left:50%;top:50%;border:.4vw solid rgba(255,255,255,.8);border-radius:50%;
    transform:translate(-50%,-50%)}
  #hk .leader .r1{width:84vh;height:84vh}#hk .leader .r2{width:70vh;height:70vh}
  #hk .leader .hand{position:absolute;left:50%;top:50%;width:.4vw;height:150vw;margin-left:-.2vw;background:#111;
    transform-origin:50% 0;will-change:transform}
  #hk .leader .num{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
    font:300 66vh "Avenir Next","Futura","Helvetica Neue",sans-serif;line-height:1}
  #hk .leader .up{position:absolute;left:0;right:0;bottom:4vh;text-align:center;font:700 2.4vw "Courier New",monospace;
    letter-spacing:.3vw;text-transform:uppercase}
  #hk .dots{position:absolute;top:50vh;left:0;right:0;text-align:center;font-size:4vw;letter-spacing:1.5vw;color:#ffe14a;
    -webkit-text-stroke:.15vw #7a1f00;paint-order:stroke fill}`
    // sizes follow the width on a 16:9 TV and the height on wider screens, so the two lines never overlap
    .replace(/(-?[\d.]+)vw/g, "calc($1*var(--u))") + "#hk{--u:min(1vw,1.78vh)}";

  // Goldendoodle with a red nose and a Santa hat; replaces the classic bouncing ball.
  const DOODLE = `<svg viewBox="0 0 100 110" width="100%" height="100%">
    <g fill="#c58a33"><circle cx="17" cy="62" r="11"/><circle cx="13" cy="74" r="10"/><circle cx="17" cy="86" r="9"/>
      <circle cx="83" cy="62" r="11"/><circle cx="87" cy="74" r="10"/><circle cx="83" cy="86" r="9"/></g>
    <g fill="#e3ad52"><circle cx="50" cy="68" r="29"/><circle cx="30" cy="52" r="12"/><circle cx="42" cy="46" r="12"/>
      <circle cx="58" cy="46" r="12"/><circle cx="70" cy="52" r="12"/><circle cx="26" cy="68" r="11"/><circle cx="74" cy="68" r="11"/>
      <circle cx="33" cy="86" r="11"/><circle cx="67" cy="86" r="11"/><circle cx="50" cy="93" r="12"/></g>
    <g fill="#f0c271"><circle cx="38" cy="50" r="4"/><circle cx="60" cy="49" r="4"/><circle cx="27" cy="70" r="3.5"/>
      <circle cx="73" cy="71" r="3.5"/><circle cx="36" cy="90" r="3.5"/><circle cx="64" cy="90" r="3.5"/></g>
    <ellipse cx="50" cy="81" rx="17" ry="13" fill="#f6d797"/>
    <circle cx="39" cy="66" r="4.8" fill="#2a1a0e"/><circle cx="61" cy="66" r="4.8" fill="#2a1a0e"/>
    <circle cx="40.6" cy="64.4" r="1.6" fill="#fff"/><circle cx="62.6" cy="64.4" r="1.6" fill="#fff"/>
    <path d="M45 87h10v5a5 5 0 0 1-10 0z" fill="#ff7a93"/>
    <path d="M41 86q4.5 4 9 0q4.5 4 9 0" stroke="#2a1a0e" stroke-width="2" fill="none" stroke-linecap="round"/>
    <defs><radialGradient id="hkNose" cx=".35" cy=".3"><stop offset="0" stop-color="#fff"/><stop offset=".25" stop-color="#ff4d4d"/>
      <stop offset="1" stop-color="#b3000f"/></radialGradient></defs>
    <circle cx="50" cy="78" r="7" fill="url(#hkNose)"/>
    <path d="M24 44Q36 10 60 7Q82 6 90 22Q76 18 78 42Z" fill="#d61f26"/>
    <path d="M60 7Q82 6 90 22Q80 16 74 22Z" fill="#a8141a"/>
    <rect x="19" y="37" width="64" height="13" rx="6.5" fill="#fff" transform="rotate(-4 51 43)"/>
    <circle cx="90" cy="23" r="7.5" fill="#fff"/>
  </svg>`;

  const root = document.createElement("div");
  root.id = "hk";
  root.innerHTML = `<style>${css}</style><div class="bg"></div><div class="bg"></div><video class="cv blur" muted></video><video class="cv" muted></video><div class="shade"></div>
    <div class="info"></div><div class="toast"></div><div class="credit"></div><div class="card"><div class="t"></div><div class="a"></div></div>
    <div class="dots"></div><div class="slot slot0"></div><div class="slot slot1"></div><div class="ball">${DOODLE}</div>
    <div class="leader"><div class="grain"></div><div class="scr"></div><div class="h"></div><div class="v"></div>
      <div class="ring r1"></div><div class="ring r2"></div><div class="hand"></div><div class="num"></div><div class="up"></div></div>`;
  const $ = (s) => root.querySelector(s);
  const bgs = root.querySelectorAll(".bg");
  const slots = [$(".slot0"), $(".slot1")];
  const ball = $(".ball"), cardA = $(".card .a"), dots = $(".dots"), credit = $(".credit");
  // writing text every frame forces layout work; only write when it changes
  const setText = (el, v) => { if (el.textContent !== v) el.textContent = v; };

  let open = false, loading = false, lines = [], track = null, shown = [null, null], geo = [null, null];
  let offset = +(localStorage.getItem("hk-offset") || 0), toastTimer, bgTimer, canvasTimer, bgIdx = 0;
  let dog = localStorage.getItem("hk-dog") === "1";
  ball.classList.toggle("dog", dog);

  // ---- lyrics: lrc.red (word timing) first, then Spotify's own lyrics, then LRCLIB ----
  const cache = new Map();
  // lrc.red has real per-word timing; find the track by title, artist and length.
  async function fetchLrcRed(m, durMs) {
    const opts = { headers: { "X-Client-ID": "home-karaoke" }, signal: AbortSignal.timeout(8000) };
    // Their search can return nothing for "title artist" (e.g. "Jardin d'hiver Henri Salvador"),
    // so also try the artist alone and the title alone.
    let hit;
    for (const q of [`${m.title} ${m.artist_name}`, m.artist_name, m.title]) {
      const r = await fetch(`https://lrc.red/search.json?q=${encodeURIComponent(q)}`, opts);
      hit = r.ok && pickHit((await r.json()).hits, m.title, m.artist_name, durMs);
      if (hit) break;
    }
    if (!hit) return [];
    const y = await fetch(`https://lrc.red/s/${encodeURIComponent(hit.isrc)}.lyricsfile.yaml`, opts);
    if (!y.ok) return [];
    // lrc.red marks the exact onset of each word, about 0.2 s after Spotify's line times
    // (median 216 ms on "All I Want for Christmas Is You"); lead by 250 ms so the dog lands just before.
    const lead = (x) => (x == null ? x : Math.max(0, x - 250));
    return parseLyricsfile(await y.text()).map((l) => ({ ...l, start: lead(l.start), end: lead(l.end),
      words: l.words.map((w) => ({ ...w, start: lead(w.start), end: lead(w.end) })) }));
  }

  async function fetchLyrics(item) {
    const id = item.uri.split(":")[2];
    try {
      const red = await fetchLrcRed(item.metadata || {}, +(item.metadata?.duration) || Spicetify.Player.getDuration());
      if (red.length) return red;
    } catch {}
    try {
      const body = await Spicetify.CosmosAsync.get(
        `https://spclient.wg.spotify.com/color-lyrics/v2/track/${id}?format=json&vocalRemoval=false&market=from_token`);
      const l = body?.lyrics;
      if (l?.syncType === "LINE_SYNCED") return l.lines.map((x) => ({ start: +x.startTimeMs, text: x.words }));
    } catch {}
    const m = item.metadata || {};
    const q = new URLSearchParams({ track_name: m.title || item.name, artist_name: m.artist_name || "",
      album_name: m.album_title || "", duration: Math.round((+m.duration || item.duration?.milliseconds || 0) / 1000) });
    try {
      const r = await fetch(`https://lrclib.net/api/get?${q}`, { headers: { "x-user-agent": "home-karaoke" } });
      if (r.ok) return parseLRC((await r.json()).syncedLyrics);
    } catch {}
    return [];
  }

  async function loadTrack() {
    const item = Spicetify.Player.data?.item;
    if (!item || item.uri === track?.uri) return;
    track = item;
    lines = []; shown = [null, null]; loading = true; wordBgs = []; wordIdx = -1;
    const m = item.metadata || {};
    $(".card .t").textContent = m.title || item.name || "";
    $(".card .a").textContent = m.artist_name || "";
    $(".info").textContent = `♪ ${m.title || ""}  —  ${m.artist_name || ""}`;
    $(".leader .up").textContent = `${m.title || ""}  —  ${m.artist_name || ""}`;
    if (!cache.has(item.uri)) cache.set(item.uri, fetchLyrics(item));
    const raw = await cache.get(item.uri);
    if (track !== item) return;
    lines = buildLines(raw, Spicetify.Player.getDuration()); loading = false;
    wordBgs = pickKeywords(lines);
    if (raw.length) toast(raw.some((l) => l.words?.length) ? "Word timing: exact" : "Line timing only: words are estimated");
  }

  // ---- backgrounds: Unsplash and Pexels photos for the theme (T switches), alternating, with a
  //      slow pan. Without keys or budget: random picsum photos, then the album art. ----
  // "a + b" mixes two searches, one photo of each in turn.
  const THEMES = ["christmas + winter landscape", "christmas lights", "winter landscape", "winter snow", "fireplace", "city lights night"];
  let theme = +(localStorage.getItem("hk-theme") || 0) % THEMES.length;
  let photos = [], photoIdx = 0;
  // A demo Unsplash app may make 50 requests an hour, and both photo lists and the
  // "photo shown" reports count: keep 5 spare. Pexels allows 25,000 a month. The logs survive
  // Spotify restarts.
  function api(name, max, url, headers) {
    const log = JSON.parse(localStorage.getItem(`hk-${name}-log`) || "[]").filter((t) => t > Date.now() - 3600e3);
    if (log.length >= max) return null;
    log.push(Date.now()); localStorage.setItem(`hk-${name}-log`, JSON.stringify(log));
    return fetch(url, { headers }).then((r) => (r.ok ? r.json() : Promise.reject()));
  }
  function unsplash(url) {
    const key = window.HK_KEYS?.unsplash; // from ~/.config/spicetify/Extensions/karaoke-keys.js
    return key && api("unsplash", 45, url.startsWith("http") ? url : "https://api.unsplash.com" + url,
      { Authorization: `Client-ID ${key}`, "Accept-Version": "v1" });
  }
  function pexels(q) {
    const key = window.HK_KEYS?.pexels;
    const page = 1 + Math.floor(Math.random() * 10); // a different set of 30 each time
    return key && api("pexels", 60, `https://api.pexels.com/v1/search?query=${q}&orientation=landscape&per_page=30&page=${page}`, { Authorization: key });
  }
  const soft = (p) => (p || Promise.reject()).catch(() => null);
  function loadPhotos() {
    const qs = THEMES[theme].split(" + ").map(encodeURIComponent);
    return Promise.all([
      // Unsplash is switched off for now (Pexels only). To switch it back on, uncomment this line.
      // soft(unsplash(`/photos/random?count=30&orientation=landscape&content_filter=high&query=${qs[0]}`)),
      ...qs.map((q) => soft(pexels(q))),
    ]).then((lists) => {
      lists = lists.map((l) => Array.isArray(l)
        ? l.map((p) => ({ url: `${p.urls.raw}&w=2560&q=80&fm=jpg&fit=crop`, credit: `${p.user.name} / Unsplash`, report: p.links.download_location }))
        : (l?.photos || []).map((p) => ({ url: `${p.src.original}?auto=compress&cs=tinysrgb&w=2560`, credit: `${p.photographer} / Pexels`, reported: true })));
      const mixed = [];
      for (let i = 0; i < Math.max(...lists.map((l) => l.length)); i++) mixed.push(...lists.map((l) => l[i]).filter(Boolean));
      if (mixed.length) { photos = mixed; photoIdx = 0; }
    });
  }
  // Next photo that needs no report (Pexels), is already reported to Unsplash, or that the budget
  // allows to report now. After a full round, fetch a fresh batch.
  function pick() {
    for (let i = 0; i < photos.length; i++) {
      if (photoIdx && photoIdx % photos.length === 0) loadPhotos();
      const p = photos[photoIdx++ % photos.length];
      if (p.reported || (unsplash(p.report)?.catch(() => {}) && (p.reported = true))) return p;
    }
    return null;
  }
  function showPhoto(p, word) {
    const img = new Image();
    const show = (url) => {
      const el = bgs[bgIdx % 2], old = bgs[(bgIdx + 1) % 2];
      el.style.backgroundImage = `url("${url}")`;
      el.classList.toggle("alt", bgIdx % 4 > 1);
      el.classList.remove("on"); void el.offsetWidth; el.classList.add("on");
      old.classList.remove("on");
      bgIdx++;
      setText(credit, p ? `${word ? `« ${word} »   ·   ` : ""}Photo: ${p.credit}` : "");
    };
    img.onload = () => show(img.src);
    img.onerror = () => { const a = track?.metadata?.image_xlarge_url; if (a) show(a.replace("spotify:image:", "https://i.scdn.co/image/")); };
    img.src = p ? p.url : `https://picsum.photos/1920/1080?random=${Date.now()}`;
  }
  // Theme photo every 15 s, unless a lyric photo appeared in the last 20 s.
  function nextBg() { if (Date.now() - lastWordBg > 20000) showPhoto(pick()); }

  // ---- Canvas: mirror the short looping video Spotify shows for some songs (C switches on/off).
  //      Spotify plays it in its Now Playing panel; we copy that player's picture live. ----
  let canvasMode = localStorage.getItem("hk-canvas") === "1", canvasSrc = null;
  const cvs = root.querySelectorAll(".cv");
  function openNowPlaying() {
    const b = [...document.querySelectorAll("button")].find((x) => /now playing view/i.test(x.getAttribute("aria-label") || ""));
    if (b && b.getAttribute("aria-pressed") === "false") b.click();
  }
  function canvasTick() {
    const v = canvasMode && [...document.querySelectorAll("video")].find((x) => !root.contains(x) && x.videoWidth && !x.paused);
    if ((v || null) !== canvasSrc) {
      canvasSrc = v || null;
      for (const c of cvs) { c.srcObject = canvasSrc ? canvasSrc.captureStream() : null; if (canvasSrc) c.play().catch(() => {}); }
    }
    root.classList.toggle("canvas", !!canvasSrc);
  }

  // ---- lyric photos: a photo for a word of the line being sung (I switches on/off) ----
  let wordBgs = [], wordIdx = -1, lastWordBg = 0;
  let lyricPhotos = localStorage.getItem("hk-lyricphotos") !== "0";
  const wordCache = new Map(); // "word|language" -> promise of photos
  function wordPhotos(k) {
    const id = k.q + "|" + k.lang, key = window.HK_KEYS?.pexels;
    if (!wordCache.has(id)) {
      const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(k.q)}&locale=${k.lang}&orientation=landscape&per_page=5`;
      wordCache.set(id, soft(key && api("pexels-lyrics", 150, url, { Authorization: key })).then((r) => {
        const list = (r?.photos || []).map((p) => ({ url: `${p.src.original}?auto=compress&cs=tinysrgb&w=2560`, credit: `${p.photographer} / Pexels` }));
        if (!list.length) wordCache.delete(id); // budget used up or nothing found: try again next time
        return list;
      }));
    }
    return wordCache.get(id);
  }
  // Search and preload the photo once; the same photo is used when its line comes.
  const prepare = (k) => (k.ready ||= wordPhotos(k).then((list) => {
    const p = list[Math.floor(Math.random() * list.length)];
    if (p) new Image().src = p.url;
    return p;
  }));
  function wordFrame(t) {
    let i = -1;
    while (i + 1 < wordBgs.length && wordBgs[i + 1].at <= t) i++;
    if (wordBgs[i + 1] && wordBgs[i + 1].at - t < 6000) prepare(wordBgs[i + 1]);
    if (i === wordIdx) return;
    wordIdx = i;
    if (i >= 0) prepare(wordBgs[i]).then((p) => { if (p && wordIdx === i) { lastWordBg = Date.now(); showPhoto(p, wordBgs[i].q); } });
  }

  // ---- drawing ----
  function setSlot(s, idx) {
    if (shown[s] === idx) return;
    shown[s] = idx;
    const l = lines[idx];
    const esc = (x) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const words = l ? l.words.map((w) => `<span>${esc(w.text.trimEnd())}</span>${/\s$/.test(w.text) ? " " : ""}`).join("") : "";
    slots[s].innerHTML = l ? `<div class="ln"><div class="base">${words}</div><div class="fill">${words}</div></div>` : "";
    geo[s] = null;
    if (!l) return;
    const ln = slots[s].firstChild, max = innerWidth * 0.92;
    if (ln.offsetWidth > max) ln.style.fontSize = `${(parseFloat(getComputedStyle(ln).fontSize) * max) / ln.offsetWidth}px`;
    const r = root.getBoundingClientRect();
    const spans = [...ln.querySelectorAll(".base span")];
    const lr = ln.getBoundingClientRect();
    geo[s] = {
      top: lr.top - r.top,
      lineLeft: lr.left,
      edges: spans.map((sp) => { const b = sp.getBoundingClientRect(); return { l: b.left - lr.left, w: b.width, cx: b.left - r.left + b.width / 2 }; }),
    };
  }

  function wipe(s, px) {
    const ln = slots[s].firstChild;
    if (ln) ln.lastChild.style.clipPath = `inset(-20% calc(100% - ${px}px) -20% 0)`;
  }

  const lerp = (a, b, f) => a + (b - a) * f;
  function placeBall(x, y, hop, f) {
    const h = Math.sin(Math.PI * f) * hop;
    const squash = f < 0.08 || f > 0.92 ? "scale(1.2,.82)" : "scale(1)";
    const tilt = dog && hop ? (f - 0.5) * 24 : 0; // the dog leans back on take-off, forward on landing
    ball.style.opacity = 1;
    // transform only: the browser moves a ready-made picture instead of redrawing it every frame
    ball.style.transform = `translate(${x}px,${y - h}px) ${squash} rotate(${tilt}deg)`;
  }

  // ---- get ready: wait at 0:00 behind a vintage film countdown (5 to 1, with beeps),
  //      then start; Space starts right away ----
  const TICK_MS = 1500, READY_MS = 5 * TICK_MS; // 5 numbers, 1.5 s each
  const leader = $(".leader"), num = $(".leader .num"), hand = $(".leader .hand");
  let readyAt = 0; // clock time when the song will start; 0 = not waiting
  let opening = false, openTimer;
  let fresh = false, lastFrame = 0; // countdown not drawn yet; time of the last drawn countdown frame
  // novocals.swift plays the music `delay` ms late (without the singer): start the song that
  // early during the countdown and show the lyrics that late. 0 when novocals is not running.
  let delay = 0, started = false;
  const total = () => Math.max(READY_MS, delay);
  function checkDelay() {
    fetch("http://127.0.0.1:47800/delay").then((r) => r.text()).then((v) => (delay = +v || 0), () => (delay = 0));
  }
  let actx;
  function beep() {
    try {
      actx ||= new AudioContext();
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = 1000; g.gain.value = 0.2;
      o.connect(g).connect(actx.destination);
      o.start(); o.stop(actx.currentTime + 0.12);
    } catch {}
  }
  function getReady() {
    Spicetify.Player.pause(); Spicetify.Player.seek(0);
    readyAt = Date.now() + total();
    num.textContent = ""; fresh = true; started = false;
  }
  function go() {
    readyAt = 0;
    Spicetify.Player.seek(0); Spicetify.Player.play();
  }

  function frame() {
    if (!open) return;
    requestAnimationFrame(frame);
    if (readyAt) {
      // The screen freezes for a moment while it opens; hold the clock during a freeze,
      // or the "5" is cut short.
      const now = Date.now();
      // Screen still opening (macOS fullscreen animation): show the empty film and wait.
      if (opening) { fresh = true; leader.classList.add("on"); return; }
      // First frame: show only the empty film, so the "5" and its beep come after the freeze.
      if (fresh) { fresh = false; readyAt = now + total(); lastFrame = now; leader.classList.add("on"); return; }
      if (now - lastFrame > 250) readyAt += now - lastFrame;
      lastFrame = now;
      const left = readyAt - now;
      if (delay && !started && left <= delay) { started = true; Spicetify.Player.seek(0); Spicetify.Player.play(); }
      // playing again after our pause settled: someone pressed play on a phone or in Spotify
      if (!started && left < total() - 1500 && Spicetify.Player.isPlaying()) readyAt = 0;
      else if (left <= 0) started ? (readyAt = 0) : go();
      else {
        const n = left > READY_MS ? "" : String(Math.ceil(left / TICK_MS));
        if (num.textContent !== n) { num.textContent = n; if (n) beep(); }
        hand.style.transform = `rotate(${180 + (1 - (left % TICK_MS) / TICK_MS) * 360}deg)`; // one sweep per number
        leader.classList.add("on");
        return;
      }
    }
    leader.classList.remove("on");
    const t = Spicetify.Player.getProgress() + offset - delay;
    if (lyricPhotos) wordFrame(t);
    const st = locate(lines, t);
    const singing = ["sing", "between", "countdown", "done"].includes(st.mode);
    $(".card").style.opacity = singing ? 0 : 1;
    setText(cardA, st.mode === "end" ? "★ Great job! ★"
      : st.mode === "nolyrics" ? (loading ? "" : "No lyrics found. Sing it your way!") : track?.metadata?.artist_name || "");
    setText(dots, st.mode === "countdown" ? "●".repeat(st.dots) : "");
    ball.style.opacity = 0;
    if (!singing) { slots.forEach((el) => (el.style.opacity = 0)); return; }
    slots.forEach((el) => (el.style.opacity = 1));

    const b = st.base;
    setSlot(b % 2, b);
    setSlot((b + 1) % 2, b + 1 < lines.length ? b + 1 : null);
    const g = geo[b % 2], gn = geo[(b + 1) % 2];
    if (!g) return;
    const hop = innerHeight * 0.05, y = (gg) => gg.top - innerHeight * 0.02;
    wipe((b + 1) % 2, 0);

    if (st.mode === "sing") {
      const e = g.edges[st.word], n = g.edges[st.word + 1];
      wipe(b % 2, e.l + e.w * st.frac);
      placeBall(n ? lerp(e.cx, n.cx, st.frac) : e.cx, y(g), n ? hop : hop * 0.4, st.frac);
    } else if (st.mode === "countdown") {
      wipe(b % 2, 0);
      placeBall(g.edges[0].cx, y(g), hop * 0.6, st.frac);
    } else {
      wipe(b % 2, 99999);
      const last = g.edges[g.edges.length - 1];
      if (st.mode === "between" && gn) placeBall(lerp(last.cx, gn.edges[0].cx, st.frac), lerp(y(g), y(gn), st.frac), hop * 1.5, st.frac);
    }
  }

  function toast(msg) {
    const el = $(".toast");
    el.textContent = msg; el.style.opacity = 1;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.style.opacity = 0), 1500);
  }

  function onKey(e) {
    if (!open) {
      // K opens the karaoke screen, unless typing (search box) or used with Cmd/Ctrl/Alt
      const typing = e.target.closest?.("input, textarea, [contenteditable=true]");
      if ((e.key === "k" || e.key === "K") && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation(); show();
      }
      return;
    }
    const k = e.key;
    if (k === "Escape") close();
    else if (k === " ") readyAt ? go() : Spicetify.Player.togglePlay();
    else if (k === "ArrowRight") Spicetify.Player.next();
    else if (k === "ArrowLeft") getReady(); // restart this song, with the countdown
    else if (k === "[" || k === "]") {
      offset += k === "]" ? 100 : -100;
      localStorage.setItem("hk-offset", offset);
      toast(`Lyrics ${offset >= 0 ? "+" : ""}${(offset / 1000).toFixed(1)} s`);
    } else if (k === "d" || k === "D") {
      dog = !dog;
      localStorage.setItem("hk-dog", dog ? "1" : "0");
      ball.classList.toggle("dog", dog);
      toast(dog ? "Goldendoodle" : "Ball");
    } else if (k === "c" || k === "C") {
      canvasMode = !canvasMode;
      localStorage.setItem("hk-canvas", canvasMode ? "1" : "0");
      if (canvasMode) openNowPlaying();
      toast(canvasMode ? "Spotify video: on (when the song has one)" : "Spotify video: off");
    } else if (k === "i" || k === "I") {
      lyricPhotos = !lyricPhotos; wordIdx = -1;
      localStorage.setItem("hk-lyricphotos", lyricPhotos ? "1" : "0");
      toast(lyricPhotos ? "Photos from the lyrics: on" : "Photos from the lyrics: off");
    } else if (k === "t" || k === "T") {
      theme = (theme + 1) % THEMES.length;
      localStorage.setItem("hk-theme", theme);
      toast(`Theme: ${THEMES[theme]}`);
      loadPhotos().then(nextBg);
    } else if ((k === "v" || k === "V") && delay) {
      fetch("http://127.0.0.1:47800/voice").then((r) => r.text())
        .then((v) => toast(`Singer ${v} in ${Math.round(delay / 1000)} s`), () => toast("novocals is not running"));
    } else return;
    e.preventDefault(); e.stopPropagation();
  }

  function show() {
    open = true;
    // The countdown waits until fullscreen has finished opening (see fullscreenchange),
    // or 2.5 s if fullscreen never comes.
    opening = true;
    clearTimeout(openTimer); openTimer = setTimeout(() => (opening = false), 2500);
    document.body.appendChild(root);
    root.requestFullscreen?.().catch(() => {});
    checkDelay(); getReady(); loadTrack();
    if (photos.length) nextBg(); else loadPhotos().then(nextBg);
    bgTimer = setInterval(nextBg, 15000);
    if (canvasMode) openNowPlaying();
    canvasTimer = setInterval(canvasTick, 1000);
    requestAnimationFrame(frame);
  }
  function close() {
    open = false; readyAt = 0;
    clearInterval(bgTimer); clearInterval(canvasTimer);
    if (document.fullscreenElement) document.exitFullscreen();
    root.remove();
  }

  document.addEventListener("keydown", onKey, true);
  document.addEventListener("fullscreenchange", () => {
    if (open && !document.fullscreenElement) close();
    else if (open) { clearTimeout(openTimer); openTimer = setTimeout(() => (opening = false), 700); }
  });
  addEventListener("resize", () => (shown = [null, null]));
  Spicetify.Player.addEventListener("songchange", () => {
    checkDelay();
    if (open && Spicetify.Player.data?.item?.uri !== track?.uri) getReady();
    loadTrack();
  });
  const mic = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/></svg>`;
  new Spicetify.Topbar.Button("Karaoke", mic, () => (open ? close() : show()));
}
