const LYRIC_GROUP_SEPARATOR = "\u001e";

/** Split the stored lyric representation into synchronized phrase blocks. */
export function splitLyricGroups(value) {
  const source = String(value ?? "");
  return source.includes(LYRIC_GROUP_SEPARATOR)
    ? source.split(LYRIC_GROUP_SEPARATOR)
    : source.split(/\r?\n/);
}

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
  const previous = splitLyricGroups(previousText);
  const next = splitLyricGroups(nextText);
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

/** Select the latest eligible image trigger; a lyric trigger only applies to its active lyric line. */
export function activeScoreForCue(scores, currentTime, currentLine) {
 const now=Number(currentTime);
 if(!Array.isArray(scores)||!Number.isFinite(now)||now<0)return null;
 const eligible=scores.filter(s=>Number.isFinite(s?.displayAt)&&s.displayAt>=0&&s.displayAt<=now&&(s.displayMode!=="lyric"||(Number.isInteger(currentLine)&&Number(s.displayLine)===currentLine))).slice().sort((a,b)=>a.displayAt-b.displayAt||(Number(a.created)||0)-(Number(b.created)||0)||String(a.id||"").localeCompare(String(b.id||"")));
 return eligible.length?eligible[eligible.length-1]:null;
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


/**
 * Parse an LRC lyric file into plain lyric lines and line-based time cues.
 * Supports [MM:SS], [MM:SS.t], [MM:SS.ttt], multiple timestamps per line,
 * and the optional [offset:+/-milliseconds] header.
 */
export function parseLrc(value) {
  const source = String(value ?? "").replace(/^\uFEFF/, "");
  const sourceLines = source.split(/\r?\n/);
  let offsetSeconds = 0;

  for (const line of sourceLines) {
    const offset = line.match(/^\s*\[offset\s*:\s*([+-]?\d+)\s*\]\s*$/i);
    if (offset) offsetSeconds = Number(offset[1]) / 1000;
  }

  const timestampPattern = /\[(\d{1,4}):(\d{1,2})(?:[.,](\d{1,3}))?\]/g;
  const entries = [];

  sourceLines.forEach((line, sourceIndex) => {
    const tags = [...line.matchAll(timestampPattern)];
    if (!tags.length) return;

    const lyric = line.replace(timestampPattern, "").trim();
    if (!lyric) return;

    tags.forEach((tag, tagIndex) => {
      const minutes = Number(tag[1]);
      const seconds = Number(tag[2]);
      if (seconds >= 60) return;

      const fraction = tag[3] ? Number("0." + tag[3]) : 0;
      const time = Math.max(0, minutes * 60 + seconds + fraction + offsetSeconds);
      entries.push({ lyric, time: Number(time.toFixed(3)), sourceIndex, tagIndex });
    });
  });

  entries.sort((a, b) =>
    a.time - b.time || a.sourceIndex - b.sourceIndex || a.tagIndex - b.tagIndex
  );

  const lyrics = entries.map(entry => entry.lyric);
  const cues = entries.map((entry, line) => ({ line, time: entry.time }));
  return { lyrics: lyrics.join("\n"), cues };
}

/**
 * Parse inline timestamps into synchronized phrase blocks.
 * A timestamp starts a block; following physical lines stay in that block
 * until the next timestamp. Untagged lines before the first timestamp remain
 * independent lines for backwards compatibility.
 */
export function parseInlineLyricTimes(value) {
  const source = String(value ?? "");
  if (source.includes(LYRIC_GROUP_SEPARATOR)) {
    const groups = splitLyricGroups(source);
    return {
      lyrics: groups.join("\n"),
      groupedLyrics: source,
      groups,
      cues: [],
      sourceLineToBlock: groups.map((_, index) => index),
      blockStartLines: groups.map((_, index) => index)
    };
  }

  const sourceLines = source.split(/\r?\n/);
  const cleanLines = [];
  const groups = [];
  const cues = [];
  const sourceLineToBlock = [];
  const blockStartLines = [];
  let activeBlock = -1;

  sourceLines.forEach((line, sourceIndex) => {
    let lyric = line;
    let match = line.match(/^\s*,\[(\d+(?:\.\d{1,3})?)\]\s*(.*)$/);
    if (match) {
      const time = Number(match[1]);
      lyric = match[2];
      if (Number.isFinite(time) && time >= 0) {
        activeBlock = groups.length;
        groups.push(lyric);
        blockStartLines.push(sourceIndex);
        sourceLineToBlock[sourceIndex] = activeBlock;
        cues.push({ line: activeBlock, time });
      } else {
        activeBlock = -1;
        groups.push(line);
        blockStartLines.push(sourceIndex);
        sourceLineToBlock[sourceIndex] = groups.length - 1;
      }
    } else {
      match = line.match(/^(.*?)\s*,\[(\d+(?:\.\d{1,3})?)\]\s*$/);
      if (match) {
        const time = Number(match[2]);
        lyric = match[1].trimEnd();
        if (Number.isFinite(time) && time >= 0) {
          activeBlock = groups.length;
          groups.push(lyric);
          blockStartLines.push(sourceIndex);
          sourceLineToBlock[sourceIndex] = activeBlock;
          cues.push({ line: activeBlock, time });
        } else {
          activeBlock = -1;
          groups.push(line);
          blockStartLines.push(sourceIndex);
          sourceLineToBlock[sourceIndex] = groups.length - 1;
        }
      } else if (activeBlock >= 0) {
        groups[activeBlock] = groups[activeBlock]
          ? groups[activeBlock] + "\n" + line
          : line;
        sourceLineToBlock[sourceIndex] = activeBlock;
      } else {
        activeBlock = -1;
        groups.push(line);
        blockStartLines.push(sourceIndex);
        sourceLineToBlock[sourceIndex] = groups.length - 1;
      }
    }
    cleanLines.push(lyric);
  });

  return {
    lyrics: cleanLines.join("\n"),
    groupedLyrics: groups.join(LYRIC_GROUP_SEPARATOR),
    groups,
    cues,
    sourceLineToBlock,
    blockStartLines
  };
}
const AUDIO_MIME_BY_EXTENSION = {
  mp3: ["audio/mpeg", "audio/mp3"],
  wav: ["audio/wav", "audio/x-wav"],
  m4a: ['audio/mp4; codecs="mp4a.40.2"', "audio/x-m4a", "audio/mp4"],
  aac: ["audio/aac", 'audio/mp4; codecs="mp4a.40.2"', "audio/mp4"],
  ogg: ['audio/ogg; codecs="vorbis"', 'audio/ogg; codecs="opus"', "audio/ogg"],
  opus: ['audio/ogg; codecs="opus"', "audio/opus"],
  flac: ["audio/flac"],
  aiff: ["audio/aiff", "audio/x-aiff"],
  aif: ["audio/aiff", "audio/x-aiff"],
  aifc: ["audio/aiff", "audio/x-aiff"],
  caf: ["audio/x-caf", "audio/caf"],
  webm: ['audio/webm; codecs="opus"', "audio/webm"]
};

/** Return likely MIME candidates for a user-selected audio file. */
export function audioMimeCandidates(file) {
  const name = String(file?.name ?? "");
  const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const declaredType = String(file?.type ?? "").trim().toLowerCase();
  const candidates = [];
  if (declaredType.startsWith("audio/")) candidates.push(declaredType);
  candidates.push(...(AUDIO_MIME_BY_EXTENSION[extension] ?? []));
  return [...new Set(candidates)];
}

/** Use the browser's own decoder capability report instead of trusting the filename. */
export function canPlayAudioFile(file, canPlayType) {
  if (typeof canPlayType !== "function") return false;
  return audioMimeCandidates(file).some((mime) => {
    try {
      const support = String(canPlayType(mime) ?? "").toLowerCase();
      return support === "maybe" || support === "probably";
    } catch {
      return false;
    }
  });
}


/**
 * Estimate an MP3's duration by summing MPEG audio frame lengths.
 * Unlike container duration hints, this handles variable-bitrate MP3s whose
 * duration metadata is missing or incorrect (common in browser playback).
 */
export function estimateMp3Duration(data) {
  const bytes = data instanceof Uint8Array
    ? data
    : data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : null;
  if (!bytes || bytes.length < 16) return null;

  let offset = 0;
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    offset = 10 + size + ((bytes[5] & 0x10) ? 10 : 0);
  }

  const sampleRates = [44100, 48000, 32000];
  let duration = 0;
  let frames = 0;
  let cursor = offset;
  while (cursor + 4 <= bytes.length) {
    const header = (bytes[cursor] << 24) | (bytes[cursor + 1] << 16) |
      (bytes[cursor + 2] << 8) | bytes[cursor + 3];
    if ((header >>> 21) !== 0x7ff) { cursor++; continue; }
    const versionBits = (header >>> 19) & 3;
    const layerBits = (header >>> 17) & 3;
    const bitrateIndex = (header >>> 12) & 15;
    const sampleRateIndex = (header >>> 10) & 3;
    if (versionBits === 1 || layerBits === 0 || bitrateIndex === 0 ||
        bitrateIndex === 15 || sampleRateIndex === 3) { cursor++; continue; }

    const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5;
    const layer = 4 - layerBits;
    const baseRate = sampleRates[sampleRateIndex];
    const sampleRate = version === 1 ? baseRate : version === 2 ? baseRate / 2 : baseRate / 4;
    const mpeg1Rates = {
      1: [0,32,64,96,128,160,192,224,256,288,320,352,384,416,448],
      2: [0,32,48,56,64,80,96,112,128,160,192,224,256,320,384],
      3: [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]
    };
    const mpeg2Rates = {
      1: [0,32,48,56,64,80,96,112,128,144,160,176,192,224,256],
      2: [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160],
      3: [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]
    };
    const kbps = (version === 1 ? mpeg1Rates : mpeg2Rates)[layer][bitrateIndex];
    const padding = (header >>> 9) & 1;
    const samples = layer === 1 ? 384 : layer === 2 || version === 1 ? 1152 : 576;
    const frameLength = layer === 1
      ? Math.floor(12 * kbps * 1000 / sampleRate + padding) * 4
      : Math.floor((layer === 3 && version !== 1 ? 72 : 144) * kbps * 1000 / sampleRate) + padding;
    if (frameLength < 4 || cursor + frameLength > bytes.length) { cursor++; continue; }

    duration += samples / sampleRate;
    frames++;
    cursor += frameLength;
  }

  return frames >= 4 && Number.isFinite(duration) && duration > 0 ? duration : null;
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


/** Normalize five-band equalizer settings to safe, bounded gain values. */
export function normalizeEqualizerSettings(settings = {}) {
  const source = Array.isArray(settings?.gains) ? settings.gains : [];
  const gains = Array.from({ length: 5 }, (_, index) => {
    const value = Number(source[index]);
    if (!Number.isFinite(value)) return 0;
    return Math.min(9, Math.max(-9, Math.round(value * 2) / 2));
  });
  return {
    enabled: settings?.enabled !== false,
    preset: typeof settings?.preset === "string" && settings.preset.trim()
      ? settings.preset.trim()
      : "flat",
    gains,
  };
}

/** Return 16:9 or 9:16 canvas dimensions at the selected short-edge resolution. */
export function videoCanvasDimensions(aspect = "landscape", quality = "1080") {
  const shortSide = quality === "720" ? 720 : 1080;
  return aspect === "portrait"
    ? { width: shortSide, height: Math.round(shortSide * 16 / 9) }
    : { width: Math.round(shortSide * 16 / 9), height: shortSide };
}

/**
 * Build a video lyric timeline relative to a selected audio segment.
 * Existing in-range cues remain exact; missing non-empty lines are interpolated
 * between neighbouring cues when autoSync is enabled.
 */
export function buildVideoCueTimeline(lyrics, cues = [], startTime = 0, endTime = 0, autoSync = true) {
  const start = Number(startTime);
  const end = Number(endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return [];
  const lines = splitLyricGroups(lyrics);
  const nonEmpty = lines.flatMap((line, index) => line.trim() ? [index] : []);
  if (!nonEmpty.length) return [];

  const valid = new Map();
  for (const cue of cues || []) {
    const line = Number(cue?.line);
    const time = Number(cue?.time);
    if (Number.isInteger(line) && nonEmpty.includes(line) && Number.isFinite(time) && time >= start && time <= end) {
      if (!valid.has(line) || time < valid.get(line)) valid.set(line, time);
    }
  }

  const anchors = nonEmpty
    .filter(line => valid.has(line))
    .map(line => ({ line, time: valid.get(line) }))
    .sort((a, b) => a.line - b.line);

  if (!autoSync) {
    return anchors.map(cue => ({ line: cue.line, time: cue.time - start }))
      .sort((a, b) => a.time - b.time || a.line - b.line);
  }

  const firstLine = nonEmpty[0];
  const lastLine = nonEmpty[nonEmpty.length - 1];
  return nonEmpty.map((line, index) => {
    if (valid.has(line)) return { line, time: valid.get(line) - start };
    const left = [...anchors].reverse().find(anchor => anchor.line < line);
    const right = anchors.find(anchor => anchor.line > line);
    let absolute;
    if (left && right) {
      const fraction = (line - left.line) / (right.line - left.line);
      absolute = left.time + (right.time - left.time) * fraction;
    } else if (right) {
      const lineSpan = right.line - firstLine;
      const fraction = lineSpan > 0 ? (line - firstLine) / lineSpan : 0;
      absolute = start + (right.time - start) * fraction;
    } else if (left) {
      const lineSpan = lastLine - left.line;
      const fraction = lineSpan > 0 ? (line - left.line) / lineSpan : 0;
      absolute = left.time + (end - left.time) * fraction;
    } else {
      absolute = start + (end - start) * index / nonEmpty.length;
    }
    return { line, time: Math.max(0, Math.min(end - start, absolute - start)) };
  }).sort((a, b) => a.time - b.time || a.line - b.line);
}
