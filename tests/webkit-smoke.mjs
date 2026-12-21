import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";

const root = process.cwd();
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8"
};

const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
    const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const filename = path.resolve(root, relative);
    if (!filename.startsWith(root + path.sep)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    const info = await stat(filename);
    if (!info.isFile()) throw new Error("Not a file");
    response.writeHead(200, {
      "content-type": mimeTypes[path.extname(filename)] ?? "application/octet-stream",
      "cache-control": "no-store"
    });
    response.end(await readFile(filename));
  } catch {
    response.writeHead(404).end("Not found");
  }
});

function makeWav(seconds = 2, sampleRate = 8000) {
  const samples = Math.floor(seconds * sampleRate);
  const dataBytes = samples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataBytes, 40);
  for (let index = 0; index < samples; index++) {
    const sample = Math.round(Math.sin(2 * Math.PI * 440 * index / sampleRate) * 5000);
    buffer.writeInt16LE(sample, 44 + index * 2);
  }
  return buffer;
}

let browser;
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(4173, "127.0.0.1", resolve);
  });

  browser = await webkit.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 375, height: 667 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: "block"
  });
  const page = await context.newPage();
  const pageErrors = [];
  const browserMessages = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" || message.type() === "warning") browserMessages.push(message.text());
  });

  await page.goto("http://127.0.0.1:4173/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.classList.contains("lyrics-only-app"));
  await page.waitForFunction(() => document.body.dataset.storageState === "ready", null, { timeout: 10000 });

  assert.equal(await page.locator("body > #playMode").count(), 1, "Lyrics stage should be mounted at the page root");
  assert.equal(await page.locator("body > .top").evaluate(element => getComputedStyle(element).display), "none");
  assert.equal(await page.locator("#drawerToggle").isVisible(), true, "Menu button should be visible");
  assert.equal(await page.locator("#drawerToggle").getAttribute("aria-label"), "音源・歌詞・設定を開く");
  assert.equal(await page.locator("#drawerToggle").getAttribute("aria-controls"), "appDrawer");
  assert.equal(await page.locator("#appDrawer").getAttribute("aria-hidden"), "true");
  assert.equal(await page.locator("#appDrawer").evaluate(element => element.inert), true, "Drawer must start inert");
  assert.equal(await page.locator("#playLyrics .play-empty-state").count(), 1, "First-use guidance should be visible");
  assert.equal(await page.locator("#emptyAddAudio").isVisible(), true, "First-use audio action should be visible");
  assert.equal(await page.locator("#lyricsControlDock").isHidden(), true, "Playback controls should be hidden without a track");

  await page.locator("#drawerToggle").click();
  assert.equal(await page.locator("#appDrawer").evaluate(element => element.classList.contains("open")), true);
  assert.equal(await page.locator("#appDrawer").evaluate(element => element.inert), false);
  assert.equal(await page.locator("#playMode").evaluate(element => element.inert), true, "Background stage should be inert while the menu is open");
  await page.locator("#drawerClose").click();
  assert.equal(await page.locator("#appDrawer").evaluate(element => element.inert), true);

  const chooserPromise = page.waitForEvent("filechooser");
  await page.locator("#emptyAddAudio").click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "webkit-smoke.wav",
    mimeType: "audio/wav",
    buffer: makeWav()
  });

  await page.waitForFunction(() =>
    document.querySelector("#drawerCurrentSong")?.textContent === "webkit-smoke",
  null, { timeout: 10000 }).catch(async error => {
    const state = await page.evaluate(async () => ({
      song: document.querySelector("#drawerCurrentSong")?.textContent,
      uploadStatus: document.querySelector("#uploadStatus")?.textContent,
      songCount: document.querySelector("#count")?.textContent,
      pageState: document.body.dataset.storageState,
      storage: await navigator.storage?.estimate?.().catch(() => null)
    }));
    throw new Error(`WAV import did not select the song: ${JSON.stringify(state)}; browser messages: ${browserMessages.join(" | ")}; ${error.message}`);
  });
  await page.waitForFunction(() => !document.querySelector("#appDrawer")?.classList.contains("open"));
  assert.equal(await page.locator("#playLyrics .play-empty-state").count(), 1, "A selected track without lyrics should show the next step");
  await page.locator("#emptyEditLyrics").click();
  await page.waitForFunction(() =>
    document.querySelector("#appDrawer")?.classList.contains("open") &&
    document.querySelector("#lyricsTab")?.getAttribute("aria-selected") === "true" &&
    document.querySelector("#lyricsPane")?.getAttribute("aria-hidden") === "false"
  );
  await page.locator("#lyricsTab").press("ArrowRight");
  assert.equal(await page.locator("#scoresTab").getAttribute("aria-selected"), "true", "Arrow keys should move between editing tabs");
  await page.locator("#lyricsTab").click();
  await page.locator("#lyrics").fill(",[0]\n最初の\nフレーズ\n,[0.5]\n次の\nフレーズ\n続く\nもう一行\nさらに\n続く");
  await page.waitForFunction(() =>
    document.querySelector("#playLyrics .play-lyric-line.is-current")?.lastChild?.textContent === "最初の\nフレーズ" &&
    document.querySelector("#playLyrics .play-lyric-line.is-next")?.lastChild?.textContent === "次の\nフレーズ\n続く\nもう一行\nさらに\n続く",
  null, { timeout: 6000 });
  assert.ok(
    (await page.locator("#lyricpreview .lyricline").first().evaluate(element => getComputedStyle(element, "::before").content))
      .includes("counter(lyric-phrase"),
    "Phrase preview should render an automatic sequence number"
  );
  await page.locator("#drawerClose").click();
  await page.waitForFunction(() => !document.querySelector("#appDrawer")?.classList.contains("open"));

  assert.equal(await page.locator("#lyricsControlDock #playSeek").count(), 1, "Seek bar should be beside the lyrics");
  assert.equal(await page.locator("#lyricsControlDock #playModePlay").count(), 1, "Play/pause should be beside the lyrics");
  assert.equal(await page.locator("#playModePlay use").getAttribute("href"), "#i-play", "Play should use a dedicated pictogram");
  assert.equal(await page.locator("#playPrev10 use").getAttribute("href"), "#i-rewind-10", "Rewind should use a dedicated pictogram");
  assert.equal(await page.locator("#playNext10 use").getAttribute("href"), "#i-forward-10", "Forward should use a dedicated pictogram");
  assert.equal(await page.locator("#back use").getAttribute("href"), "#i-rewind", "Main rewind should use a pictogram");
  assert.equal(await page.locator("#forward use").getAttribute("href"), "#i-forward", "Main forward should use a pictogram");
  assert.equal(await page.locator("#playLyricSize").count(), 1, "Manual lyric size control should be visible");
  assert.equal(await page.locator("#lyricFontSize").count(), 0, "Duplicate lyric-size control should be removed");
  assert.equal(await page.locator("#lyricPositionReset").count(), 0, "Obsolete lyric-position control should be removed");
  assert.equal(await page.locator("#lyricsControlDock").isVisible(), true, "Playback dock should appear after a track is selected");
  assert.equal(await page.locator("#playLyricAuto").getAttribute("aria-pressed"), "true", "Auto-fit should be enabled by default");
  await page.locator("#playLyricSize").evaluate(element => {
    element.value = "42";
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(await page.locator("#playLyricAuto").getAttribute("aria-pressed"), "false", "Manual size should disable auto-fit");
  await page.locator("#playLyricAuto").click();
  assert.equal(await page.locator("#playLyricAuto").getAttribute("aria-pressed"), "true", "Auto-fit button should re-enable auto sizing");
  const nextPreviewSize = await page.locator("#playLyrics .play-lyric-line.is-next").evaluate(element => getComputedStyle(element).fontSize);
  assert.equal(await page.locator("#playLyrics .play-lyric-line.is-next").evaluate(element => element.style.getPropertyValue("--lyric-fit-size")), "", "NEXT preview must not receive auto-fit sizing");
  await page.locator("#audio").evaluate(audio => { audio.currentTime = 0.6; audio.dispatchEvent(new Event("timeupdate")); });
  await page.waitForFunction(() => document.querySelector("#playLyrics .play-lyric-line.is-current")?.textContent?.includes("次の\nフレーズ"));
  const promotedLine = await page.locator("#playLyrics .play-lyric-line.is-current").evaluate(element => ({
    fitSize: element.style.getPropertyValue("--lyric-fit-size"),
    whiteSpace: getComputedStyle(element).whiteSpace,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    lineCount: element.lastChild.textContent.split(/\r?\n/).length,
    scrollHeight: document.querySelector("#playLyricsScroll").scrollHeight,
    maxHeight: parseFloat(getComputedStyle(document.querySelector("#playLyricsScroll")).maxHeight)
  }));
  assert.ok(promotedLine.fitSize.endsWith("px"), "A lyric should receive auto-fit only after becoming current");
  assert.equal(promotedLine.whiteSpace, "pre-line");
  assert.ok(promotedLine.scrollWidth <= promotedLine.clientWidth + 2, `Promoted lyric should fit: ${JSON.stringify(promotedLine)}`);
  assert.equal(promotedLine.lineCount, 6, "Promoted multiline phrase should retain all six deliberate lines");
  assert.ok(parseFloat(promotedLine.fitSize) < 70, "Six-line phrase should shrink to fit the available height");
  assert.ok(promotedLine.scrollHeight <= promotedLine.maxHeight + 2,
    `Multiline current phrase and NEXT should fit vertically without clipping: ${JSON.stringify(promotedLine)}`);
  const computedPromotedSize = await page.locator("#playLyrics .play-lyric-line.is-current").evaluate(element => parseFloat(getComputedStyle(element).fontSize));
  assert.ok(Math.abs(computedPromotedSize - parseFloat(promotedLine.fitSize)) < 0.1, "Promoted lyric should use its newly calculated size");
  assert.equal(nextPreviewSize, "13px", "NEXT preview size should remain a stable fixed size before promotion");

  const fittedLine = await page.locator("#playLyrics .play-lyric-line.is-current").evaluate(element => ({
    whiteSpace: getComputedStyle(element).whiteSpace,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    fontSize: getComputedStyle(element).fontSize
  }));
  assert.equal(fittedLine.whiteSpace, "pre-line", "Auto-fit lyric should preserve deliberate line breaks");
  assert.ok(fittedLine.scrollWidth <= fittedLine.clientWidth + 2, `Auto-fit lyric should fit: ${JSON.stringify(fittedLine)}`);

  const audioState = await page.locator("#audio").evaluate(audio => ({
    readyState: audio.readyState,
    duration: audio.duration,
    source: audio.currentSrc.startsWith("blob:")
  }));
  assert.equal(audioState.source, true, "Selected audio should be played from its local IndexedDB Blob URL");
  assert.ok(audioState.readyState >= 1, "Audio metadata should load");
  assert.ok(audioState.duration > 1, "Audio duration should be readable");

  await page.locator("#playModePlay").click();
  await page.waitForFunction(() => {
    const audio = document.querySelector("#audio");
    return audio && audio.currentTime > 0.08;
  }, null, { timeout: 10000 });
  await page.locator("#playModePlay").click();

  assert.equal(await page.locator("#appDrawer").evaluate(element => element.inert), true);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);

  console.log("WebKit mobile smoke: PASS (lyrics-only layout, closed drawer, WAV upload, IndexedDB Blob playback, multiline phrase cues, auto-fit, play/pause)");
  await context.close();
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
