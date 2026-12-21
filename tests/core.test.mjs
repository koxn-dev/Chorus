import test from "node:test";
import assert from "node:assert/strict";
import { audioMimeCandidates, canPlayAudioFile, estimateMp3Duration, formatTime, isValidSection, remapLyricCues, normalizeCropRect, activeScoreAt, activeScoreForCue, formatScheduleTime, parseScheduleTime, normalizeOutputLevel, outputGainForLevel, normalizeEqualizerSettings, videoCanvasDimensions, buildVideoCueTimeline, parseLrc, parseInlineLyricTimes, splitLyricGroups } from "../core.mjs";

test("audio format detection follows the browser decoder support (Safari-safe)", () => {
  const safariLegacy = (mime) => {
    if (mime === "audio/mpeg" || mime === "audio/wav" || mime.includes("mp4a") || mime === "audio/x-m4a") return "probably";
    return "";
  };
  const safariModern = (mime) => {
    if (mime === "audio/ogg" || mime.includes("audio/ogg; codecs=")) return "maybe";
    return safariLegacy(mime);
  };

  assert.equal(canPlayAudioFile({ name: "choir.mp3", type: "audio/mpeg" }, safariLegacy), true);
  assert.equal(canPlayAudioFile({ name: "score.wav", type: "" }, safariLegacy), true);
  assert.equal(canPlayAudioFile({ name: "part.m4a", type: "audio/mp4" }, safariLegacy), true);
  assert.equal(canPlayAudioFile({ name: "track.ogg", type: "audio/ogg" }, safariLegacy), false);
  assert.equal(canPlayAudioFile({ name: "track.ogg", type: "audio/ogg" }, safariModern), true);
  assert.equal(canPlayAudioFile({ name: "lossless.flac", type: "audio/flac" }, safariLegacy), false);
  assert.equal(canPlayAudioFile({ name: "unknown.exe", type: "application/octet-stream" }, safariModern), false);
  assert.equal(canPlayAudioFile({ name: "track.mp3", type: "audio/mpeg" }, null), false);
  assert.deepEqual(audioMimeCandidates({ name: "song.m4a", type: "" }), [
    'audio/mp4; codecs="mp4a.40.2"', "audio/x-m4a", "audio/mp4"
  ]);
});


test("MP3 duration is measured from frames, including VBR, not unreliable duration hints", () => {
  const frameLength = 417; // MPEG-1 Layer III, 128 kbps, 44.1 kHz
  const frames = new Uint8Array(frameLength * 100);
  for (let i = 0; i < 100; i++) {
    const offset = i * frameLength;
    frames.set([0xff, 0xfb, 0x90, 0x64], offset);
  }
  assert.ok(Math.abs(estimateMp3Duration(frames) - (100 * 1152 / 44100)) < 0.001);

  const tagged = new Uint8Array(10 + frames.length);
  tagged.set([0x49,0x44,0x33,4,0,0,0,0,0,0], 0);
  tagged.set(frames, 10);
  assert.ok(Math.abs(estimateMp3Duration(tagged) - (100 * 1152 / 44100)) < 0.001);
  assert.equal(estimateMp3Duration(new Uint8Array([1,2,3,4,5])), null);
});

test("formatTime clamps invalid and negative input", () => {
  assert.equal(formatTime(65.9), "01:05");
  assert.equal(formatTime(-3), "00:00");
  assert.equal(formatTime("bad"), "00:00");
  assert.equal(formatTime(3600), "60:00");
});

test("isValidSection validates A-B ranges and known track duration", () => {
  assert.equal(isValidSection(3, 7, 10), true);
  assert.equal(isValidSection(7, 3, 10), false);
  assert.equal(isValidSection(-1, 2, 10), false);
  assert.equal(isValidSection(1, 11, 10), false);
  assert.equal(isValidSection(1, 11, 0), true);
});

test("lyric cues follow unchanged lines after insertion", () => {
  const cues = [{ line: 1, time: 12 }, { line: 2, time: 24 }];
  assert.deepEqual(
    remapLyricCues("A\nB\nC", "Intro\nA\nB\nC", cues),
    [{ line: 2, time: 12 }, { line: 3, time: 24 }]
  );
});

test("deleted or edited lines lose their cue", () => {
  const cues = [{ line: 0, time: 1 }, { line: 1, time: 2 }, { line: 2, time: 3 }];
  assert.deepEqual(
    remapLyricCues("A\nB\nC", "A\nC", cues),
    [{ line: 0, time: 1 }, { line: 1, time: 3 }]
  );
});

test("repeated lyric lines are matched in order", () => {
  const cues = [{ line: 1, time: 2 }, { line: 2, time: 3 }];
  assert.deepEqual(
    remapLyricCues("La\nLa\nEnd", "La\nNew\nLa\nEnd", cues),
    [{ line: 2, time: 2 }, { line: 3, time: 3 }]
  );
});

test("empty lyric lines remain positionally deterministic", () => {
  const cues = [{ line: 1, time: 1 }];
  assert.deepEqual(remapLyricCues("A\n\nB", "X\nA\n\nB", cues), [{ line: 2, time: 1 }]);
});

test("normalizeCropRect clamps the crop rectangle to image boundaries", () => {
  const clipped = normalizeCropRect({ x: 0.8, y: 0.1, width: 0.5, height: 0.4 });
  assert.equal(clipped.x, 0.8);
  assert.equal(clipped.y, 0.1);
  assert.ok(Math.abs(clipped.width - 0.2) < 1e-9);
  assert.equal(clipped.height, 0.4);
  assert.equal(normalizeCropRect({ x: 0, y: 0, width: 0, height: 1 }), null);
  assert.equal(normalizeCropRect({ x: NaN, y: 0, width: 1, height: 1 }), null);
});

test("activeScoreAt changes to the newest scheduled image at its timestamp", () => {
  const scores = [
    { id: "later", displayAt: 20, created: 2 },
    { id: "first", displayAt: 0, created: 1 },
    { id: "middle", displayAt: 10, created: 3 }
  ];
  assert.equal(activeScoreAt(scores, 9).id, "first");
  assert.equal(activeScoreAt(scores, 10).id, "middle");
  assert.equal(activeScoreAt(scores, 25).id, "later");
  assert.equal(activeScoreAt(scores, -1), null);
});

test("lyric-linked images follow the active lyric and respect later time triggers", () => {
 const scores=[{id:"timed",displayAt:8,created:1},{id:"lyric",displayMode:"lyric",displayLine:2,displayAt:12,created:2},{id:"later",displayAt:20,created:3}];
 assert.equal(activeScoreForCue(scores,15,2).id,"lyric");
 assert.equal(activeScoreForCue(scores,15,1).id,"timed");
 assert.equal(activeScoreForCue(scores,25,2).id,"later");
 assert.equal(activeScoreForCue(scores,5,2),null);
 assert.equal(activeScoreForCue(scores,5,null),null);
});

test("activeScoreAt uses deterministic order for images scheduled together", () => {
  const scores = [
    { id: "b", displayAt: 5, created: 2 },
    { id: "a", displayAt: 5, created: 1 }
  ];
  assert.equal(activeScoreAt(scores, 5).id, "b");
  assert.equal(activeScoreAt([{ id: "unscheduled" }], 10), null);
});

test("schedule timestamps accept MM:SS, MM:SS.t, and seconds", () => {
  assert.equal(parseScheduleTime("01:25"), 85);
  assert.equal(parseScheduleTime("01:25.5"), 85.5);
  assert.equal(parseScheduleTime("90"), 90);
  assert.equal(parseScheduleTime(""), null);
  assert.ok(Number.isNaN(parseScheduleTime("01:60")));
});

test("schedule timestamp formatting round-trips tenths of seconds", () => {
  assert.equal(formatScheduleTime(85), "01:25");
  assert.equal(formatScheduleTime(85.5), "01:25.5");
  assert.equal(formatScheduleTime(59.99), "01:00");
  assert.equal(parseScheduleTime(formatScheduleTime(125.7)), 125.7);
});

test("output level is clamped to 0–200 percent in 5 percent steps", () => {
  assert.equal(normalizeOutputLevel(87), 85);
  assert.equal(normalizeOutputLevel(260), 200);
  assert.equal(normalizeOutputLevel(-20), 0);
  assert.equal(normalizeOutputLevel(""), 0);
  assert.equal(normalizeOutputLevel("not-a-number"), 80);
});

test("output level maps to a linear Web Audio gain factor", () => {
  assert.equal(outputGainForLevel(80), 0.8);
  assert.equal(outputGainForLevel(100), 1);
  assert.equal(outputGainForLevel(150), 1.5);
  assert.equal(outputGainForLevel(250), 2);
});


test("video canvas dimensions keep exact landscape and portrait ratios", () => {
  assert.deepEqual(videoCanvasDimensions("landscape", "1080"), { width: 1920, height: 1080 });
  assert.deepEqual(videoCanvasDimensions("portrait", "1080"), { width: 1080, height: 1920 });
  assert.deepEqual(videoCanvasDimensions("landscape", "720"), { width: 1280, height: 720 });
  assert.deepEqual(videoCanvasDimensions("portrait", "720"), { width: 720, height: 1280 });
});

test("video cue timeline preserves explicit timings and interpolates missing lyric lines", () => {
  const cues = buildVideoCueTimeline("A\nB\nC\nD", [{ line: 0, time: 10 }, { line: 3, time: 40 }], 10, 50);
  assert.deepEqual(cues, [
    { line: 0, time: 0 },
    { line: 1, time: 10 },
    { line: 2, time: 20 },
    { line: 3, time: 30 }
  ]);
});

test("video cue timeline shifts section times and can disable automatic timing", () => {
  const manual = buildVideoCueTimeline("A\nB\nC", [{ line: 1, time: 30 }], 20, 60, false);
  assert.deepEqual(manual, [{ line: 1, time: 10 }]);
  const automatic = buildVideoCueTimeline("A\nB\nC", [], 20, 50, true);
  assert.deepEqual(automatic, [
    { line: 0, time: 0 },
    { line: 1, time: 10 },
    { line: 2, time: 20 }
  ]);
});

test("normalizeEqualizerSettings bounds five EQ bands to half-decibel steps", () => {
  assert.deepEqual(
    normalizeEqualizerSettings({ enabled: false, preset: "custom", gains: [-12, -1.24, 0.24, 4.26, 11, 99] }),
    { enabled: false, preset: "custom", gains: [-9, -1, 0, 4.5, 9] }
  );
  assert.deepEqual(
    normalizeEqualizerSettings(),
    { enabled: true, preset: "flat", gains: [0, 0, 0, 0, 0] }
  );
  assert.deepEqual(
    normalizeEqualizerSettings({ gains: ["bad", 2.25] }).gains,
    [0, 2.5, 0, 0, 0]
  );
});


test("parseLrc creates one lyric line and cue for each timestamp", () => {
  const parsed = parseLrc("[00:12.50]最初の歌詞\n[01:03.25]次のフレーズ");
  assert.equal(parsed.lyrics, "最初の歌詞\n次のフレーズ");
  assert.deepEqual(parsed.cues, [
    { line: 0, time: 12.5 },
    { line: 1, time: 63.25 }
  ]);
});

test("parseLrc supports multiple timestamps on one line as repeated lyric lines", () => {
  const parsed = parseLrc("[00:10.00][00:40.00]くり返す歌詞");
  assert.equal(parsed.lyrics, "くり返す歌詞\nくり返す歌詞");
  assert.deepEqual(parsed.cues, [
    { line: 0, time: 10 },
    { line: 1, time: 40 }
  ]);
});

test("parseLrc ignores metadata and applies millisecond offset", () => {
  const parsed = parseLrc(
    "[ti:曲名]\n[ar:歌手]\n[offset:+1500]\n[00:10.25]歌詞"
  );
  assert.equal(parsed.lyrics, "歌詞");
  assert.deepEqual(parsed.cues, [{ line: 0, time: 11.75 }]);
});

test("parseLrc sorts timestamps and clamps negative offsets to zero", () => {
  const parsed = parseLrc(
    "[offset:-20000]\n[00:30.00]後の行\n[00:10.00]先の行"
  );
  assert.equal(parsed.lyrics, "先の行\n後の行");
  assert.deepEqual(parsed.cues, [
    { line: 0, time: 0 },
    { line: 1, time: 10 }
  ]);
});

test("parseLrc skips malformed and untimed lines safely", () => {
  const parsed = parseLrc("[ti:曲名]\nこれは時刻なし\n[00:75.00]不正な秒数\n[00:05]有効");
  assert.equal(parsed.lyrics, "有効");
  assert.deepEqual(parsed.cues, [{ line: 0, time: 5 }]);
  assert.deepEqual(parseLrc("タグのない歌詞"), { lyrics: "", cues: [] });
});

test("inline lyric timestamps start multiline phrase blocks", () => {
  const parsed = parseInlineLyricTimes(",[12.5]\n春の風が\n吹き抜けて\n,[18]\n空を見上げて\nみんなで歌おう");
  assert.deepEqual(parsed.groups, [
    "春の風が\n吹き抜けて",
    "空を見上げて\nみんなで歌おう"
  ]);
  assert.equal(parsed.lyrics, "\n春の風が\n吹き抜けて\n\n空を見上げて\nみんなで歌おう");
  assert.deepEqual(parsed.cues, [{ line: 0, time: 12.5 }, { line: 1, time: 18 }]);
  assert.deepEqual(parsed.sourceLineToBlock, [0, 0, 0, 1, 1, 1]);
});

test("untagged lyric lines keep their original one-line-per-phrase behavior", () => {
  const parsed = parseInlineLyricTimes("A\nB\nC");
  assert.deepEqual(parsed.groups, ["A", "B", "C"]);
  assert.deepEqual(parsed.cues, []);
});

test("stored lyric blocks preserve embedded line breaks and remap as one cue", () => {
  const stored = "A\nB\u001eC\nD";
  assert.deepEqual(splitLyricGroups(stored), ["A\nB", "C\nD"]);
  assert.deepEqual(
    remapLyricCues("A\nB\u001eC\nD", "Intro\u001eA\nB\u001eC\nD", [{ line: 1, time: 20 }]),
    [{ line: 2, time: 20 }]
  );
});

test("inline lyric timestamps accept integer and millisecond seconds", () => {
  const parsed = parseInlineLyricTimes("行1,[0]\n,[85.375]行2\n行3,[120]");
  assert.deepEqual(parsed.cues, [{ line: 0, time: 0 }, { line: 1, time: 85.375 }, { line: 2, time: 120 }]);
});

test("invalid inline timestamp syntax remains ordinary lyric text", () => {
  const source = "歌詞,[-2]\n歌詞,[12.1234]\n,[12:30]歌詞";
  const parsed = parseInlineLyricTimes(source);
  assert.equal(parsed.lyrics, source);
  assert.deepEqual(parsed.groups, source.split("\n"));
  assert.deepEqual(parsed.cues, []);
});