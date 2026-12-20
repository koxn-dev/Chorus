export function formatTime(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function isValidSection(start, end, duration = 0) {
  const a = Number(start);
  const b = Number(end);
  const d = Number(duration) || 0;
  return Number.isFinite(a) && Number.isFinite(b) &&
    a >= 0 && b > a && (d <= 0 || b <= d);
}

/**
 * Keep timestamp cues attached to unchanged lyric lines after editing.
 * The longest-common-subsequence mapping avoids shifting cues when lines
 * are inserted or removed above them.
 */
export function remapLyricCues(previousText, nextText, cues = []) {
  const previous = String(previousText ?? "").split(/\r?\n/);
  const next = String(nextText ?? "").split(/\r?\n/);
  const rows = previous.length + 1;
  const cols = next.length + 1;
  const dp = Array.from({ length: rows }, () => new Uint32Array(cols));

  for (let i = previous.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      dp[i][j] = previous[i] === next[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lineMap = new Map();
  let i = 0;
  let j = 0;
  while (i < previous.length && j < next.length) {
    if (previous[i] === next[j]) {
      lineMap.set(i, j);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }

  return cues.flatMap((cue) => {
    const nextLine = lineMap.get(Number(cue.line));
    return nextLine === undefined ? [] : [{ ...cue, line: nextLine }];
  });
}
