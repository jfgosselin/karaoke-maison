// Run: node karaoke.test.js
const assert = require("assert");
const { parseLRC, parseLyricsfile, pickHit, buildLines, locate } = require("./karaoke.js");

const raw = parseLRC("[00:10.00]Jingle bells jingle bells\n[00:12.50]Jingle all the way\n[00:13.00][00:30.00]Oh what fun\n[00:20.00]♪\nno tag line");
assert.deepStrictEqual(raw.map((r) => r.start), [10000, 12500, 13000, 20000, 30000]);
assert.strictEqual(raw[2].text, "Oh what fun");

const lines = buildLines(raw, 60000);
assert.strictEqual(lines.length, 4, "the ♪-only line is dropped");
assert.strictEqual(lines[0].end, 12125, "a line ends at 85% of the gap, before the next line starts");
assert.ok(lines[2].end < 20000, "a line before a long gap gets an estimated end");
const w = lines[0].words;
assert.strictEqual(w[0].start, 10000);
assert.ok(Math.abs(w[w.length - 1].end - 12125) < 1e-6, "words fill the whole line");

assert.strictEqual(locate(lines, 1000).mode, "title");
assert.deepStrictEqual(locate(lines, 6500), { mode: "countdown", base: 0, dots: 4, frac: 0.5 });
const s = locate(lines, 10100);
assert.strictEqual(s.mode, "sing"); assert.strictEqual(s.base, 0); assert.strictEqual(s.word, 0);
assert.strictEqual(locate(lines, 12600).base, 1);
assert.strictEqual(locate(lines, 22000).mode, "break");
assert.strictEqual(locate(lines, 27000).mode, "countdown");
assert.strictEqual(locate(lines, 32000).mode, "done");
assert.strictEqual(locate(lines, 40000).mode, "end");
assert.strictEqual(locate([], 0).mode, "nolyrics");

// lrc.red Lyricsfile: real word timing, syllables, both YAML quote styles.
const yaml = `version: '1.0'
metadata:
  title: "All I Want for Christmas Is You"
lines:
  - text: "I don't want a lot for Christmas"
    start_ms: 6556
    end_ms: 12711
    words:
      - text: "I "
        start_ms: 6556
        end_ms: 8695
      - text: "don't want a lot for "
        start_ms: 8695
        end_ms: 11195
      - text: "Christ"
        start_ms: 11195
        end_ms: 11655
      - text: "mas"
        start_ms: 11655
        end_ms: 12711
  - text: 'It''s "you"'
    start_ms: 12985
plain: |
  I don't want a lot for Christmas`;
const red = parseLyricsfile(yaml);
assert.strictEqual(red.length, 2);
assert.strictEqual(red[0].words.length, 4);
assert.deepStrictEqual(red[0].words[2], { text: "Christ", start: 11195, end: 11655 });
assert.strictEqual(red[1].text, 'It\'s "you"');
const rl = buildLines(red, 20000);
assert.strictEqual(rl[0].end, 12711);
const held = locate(rl, 8000); // Mariah holds "I" for 2.1 s: the dog must still be on word 0
assert.strictEqual(held.word, 0); assert.ok(held.frac > 0.6 && held.frac < 0.7);
assert.strictEqual(locate(rl, 11300).word, 2);
assert.strictEqual(rl[1].words.length, 2, "a line without word timing falls back to the estimate");

// lrc.red hit selection: right artist, right length, title compared without punctuation or case.
const hits = [
  { title: "Jardin D 'hiver", artist: "Duo Gadjo", duration: 263.5, isrc: "X1" },
  { title: "Jardin d'hiver (Live)", artist: "Henri Salvador", duration: 201, isrc: "X2" },
  { title: "Jardin d'hiver", artist: "Henri Salvador", duration: 168, isrc: "FRS630000023" },
];
assert.strictEqual(pickHit(hits, "Jardin d'hiver", "Henri Salvador", 168000).isrc, "FRS630000023");
assert.strictEqual(pickHit(hits, "Jardin d'hiver", "Keren Ann", 168000), null);
assert.strictEqual(pickHit(undefined, "x", "y", 1), null);

// Lyric photo words: longest meaningful word, at most one per 12 s, each word once, language per line.
const kw = require("./karaoke.js").pickKeywords([
  { start: 0, text: "Je voudrais de la lumière" },
  { start: 5000, text: "Comme en Nouvelle-Angleterre" },      // too soon after the first
  { start: 13000, text: "I just want to see the ocean tonight" },
  { start: 26000, text: "Je voudrais de la lumière et du soleil" }, // "lumière" used, "voudrais" skipped
  { start: 40000, text: "yeah yeah oh oh" },                  // nothing meaningful
]);
assert.deepStrictEqual(kw, [
  { at: 0, q: "lumière", lang: "fr-FR" },
  { at: 13000, q: "tonight", lang: "en-US" },
  { at: 26000, q: "soleil", lang: "fr-FR" },
]);

console.log("all karaoke tests passed");
