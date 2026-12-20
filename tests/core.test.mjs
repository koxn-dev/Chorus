import test from "node:test";
import assert from "node:assert/strict";
import { formatTime, isValidSection, remapLyricCues } from "../core.mjs";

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
