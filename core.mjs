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

/** Clamp a normalized crop rectangle (0..1) to the image boundaries. */
export function normalizeCropRect(rect) {
  if (!rect || typeof rect !== "object") return null;
  const values = [rect.x, rect.y, rect.width, rect.height].map(Number);
  if (!values.every(Number.isFinite)) return null;
  const [rawX, rawY, rawWidth, rawHeight] = values;
  if (rawWidth <= 0 || rawHeight <= 0) return null;
  const x = Math.min(1, Math.max(0, rawX));
  const y = Math.min(1, Math.max(0, rawY));
  const right = Math.min(1, Math.max(x, rawX + rawWidth));
  const bottom = Math.min(1, Math.max(y, rawY + rawHeight));
  const width = right - x;
  const height = bottom - y;
  if (width < 0.01 || height < 0.01) return null;
  return { x, y, width, height };
}

/** Return the last scheduled score image whose start time has been reached. */
export function activeScoreAt(scores, currentTime) {
  const now = Number(currentTime);
  if (!Array.isArray(scores) || !Number.isFinite(now) || now < 0) return null;
  const eligible = scores
    .filter((score) => Number.isFinite(score?.displayAt) && score.displayAt >= 0 && score.displayAt <= now)
    .slice()
    .sort((a, b) =>
      a.displayAt - b.displayAt ||
      (Number(a.created) || 0) - (Number(b.created) || 0) ||
      String(a.id || "").localeCompare(String(b.id || ""))
    );
  return eligible.length ? eligible[eligible.length - 1] : null;
}

/** Format seconds as MM:SS or MM:SS.t for image schedule inputs. */
export function formatScheduleTime(value) {
  const totalTenths = Math.max(0, Math.round((Number(value) || 0) * 10));
  const wholeSeconds = Math.floor(totalTenths / 10);
  const tenths = totalTenths % 10;
  const minutes = Math.floor(wholeSeconds / 60);
  const seconds = wholeSeconds % 60;
  const base = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return tenths ? `${base}.${tenths}` : base;
}

/** Parse MM:SS[.t] or a plain number of seconds. */
export function parseScheduleTime(value) {
  const input = String(value ?? "").trim();
  if (!input) return null;
  const match = input.match(/^(\d{1,4}):(\d{1,2})(?:\.(\d))?$/);
  if (match) {
    const seconds = Number(match[2]);
    if (seconds >= 60) return NaN;
    return Number(match[1]) * 60 + seconds + Number(match[3] || 0) / 10;
  }
  const seconds = Number(input);
  return Number.isFinite(seconds) ? seconds : NaN;
}

/** Clamp an output level to the supported 0–200% range in 5% steps. */
export function normalizeOutputLevel(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 80;
  return Math.min(200, Math.max(0, Math.round(number / 5) * 5));
}

/** Convert a percentage output level to a Web Audio linear gain factor. */
export function outputGainForLevel(value) {
  return normalizeOutputLevel(value) / 100;
}
