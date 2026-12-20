import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { webkit } from "playwright";
import { deflateSync } from "node:zlib";

const root = process.cwd();
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
};

function makeWav(seconds = 8) {
  const rate = 22050;
  const count = rate * seconds;
  const wav = Buffer.alloc(44 + count * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + count * 2, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 5000), 44 + i * 2);
  }
  return wav;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const value of buffer) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, crc]);
}

function makePng(size = 96) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const offset = y * (size * 4 + 1);
    pixels[offset] = 0;
    for (let x = 0; x < size; x++) {
      const p = offset + 1 + x * 4;
      pixels[p] = 245;
      pixels[p + 1] = 158;
      pixels[p + 2] = 76;
      pixels[p + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function readStore(page, name) {
  return page.evaluate((storeName) => new Promise((resolve, reject) => {
    const request = indexedDB.open("chorus-lab");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(storeName, "readonly");
      const get = tx.objectStore(storeName).getAll();
      get.onsuccess = () => { resolve(get.result.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Blob ? { size: value.size, type: value.type } : value])))); db.close(); };
      get.onerror = () => { reject(get.error); db.close(); };
    };
  }), name);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const filePath = path.resolve(root, "." + relative);
    if (!filePath.startsWith(root + path.sep)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    const body = await readFile(filePath);
    response.writeHead(200, {
      "content-type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404).end("Not found");
  }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const baseUrl = "http://127.0.0.1:" + address.port + "/";
let browser;

try {
  browser = await webkit.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  page.on("requestfailed", (request) => failedRequests.push(request.url() + " :: " + request.failure()?.errorText));
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto(baseUrl, { waitUntil: "load" });
  await page.waitForTimeout(300);

  const capabilities = await page.evaluate(() => ({
    indexedDB: !!window.indexedDB,
    audioContext: !!(window.AudioContext || window.webkitAudioContext),
    dialog: typeof HTMLDialogElement.prototype.showModal === "function",
    createImageBitmap: typeof window.createImageBitmap === "function",
    canvasCapture: typeof HTMLCanvasElement.prototype.captureStream === "function",
    mediaRecorder: typeof window.MediaRecorder === "function",
  }));
  assert.equal(capabilities.indexedDB, true);
  assert.equal(capabilities.dialog, true);
  assert.equal(capabilities.audioContext, true);

  await page.locator("#audioFiles").setInputFiles({
    name: "webkit-smoke.wav",
    mimeType: "audio/wav",
    buffer: makeWav(),
  });
  try {
    await page.locator("#workspace").waitFor({ state: "visible", timeout: 6000 });
  } catch (error) {
    const state = await page.evaluate(() => ({
      toast: document.querySelector("#toast")?.textContent,
      list: document.querySelector("#songlist")?.innerText,
      inputType: document.querySelector("#audioFiles")?.files?.[0]?.type,
      fileSize: document.querySelector("#audioFiles")?.files?.[0]?.size,
      dbState: document.querySelector("#workspace")?.className,
    }));
    throw new Error("Audio import did not open workspace: " + JSON.stringify({ state, pageErrors, consoleErrors, failedRequests }) + " :: " + error.message);
  }
  await page.waitForFunction(() => Number.isFinite(document.querySelector("#audio").duration)
    && document.querySelector("#audio").duration > 7, { timeout: 10000 });
  assert.equal(await page.locator("#songtitle").innerText(), "webkit-smoke");

  await page.locator("#play").click();
  await page.waitForFunction(() => !document.querySelector("#audio").paused, { timeout: 5000 });
  await page.waitForTimeout(200);
  await page.locator("#play").click();
  await page.waitForFunction(() => document.querySelector("#audio").paused, { timeout: 3000 });

  await page.locator("#speed").click();
  assert.match(await page.locator("#speed").innerText(), /×/);

  const lyrics = page.locator("#lyrics");
  await lyrics.fill("春の風が吹く,[0.5]\n,[1.25]空を見上げて");
  await page.waitForFunction(() => document.querySelector("#saved").textContent === "保存済み", { timeout: 5000 });
  const preview = await page.locator("#lyricpreview").innerText();
  assert.match(preview, /春の風が吹く/);
  assert.match(preview, /空を見上げて/);
  assert.doesNotMatch(preview, /\[0\.5\]|\[1\.25\]/);

  await page.locator("#audio").evaluate((audio) => { audio.currentTime = 2.1; });
  await lyrics.evaluate((element) => {
    const cursor = element.value.indexOf("\n") + 1;
    element.focus();
    element.setSelectionRange(cursor, cursor);
  });
  await page.locator("#tagline").click();
  let storedSongs = await readStore(page, "songs");
  assert.equal(storedSongs.length, 1);
  assert.equal(storedSongs[0].lyrics, "春の風が吹く\n空を見上げて");
  assert.equal(storedSongs[0].lyricsInput, "春の風が吹く,[0.5]\n空を見上げて");
  assert.ok(storedSongs[0].cues.some((cue) => cue.line === 1 && cue.time >= 1.5));

  await page.reload({ waitUntil: "load" });
  await page.locator("#workspace").waitFor({ state: "visible" });
  assert.equal(await page.locator("#lyrics").inputValue(), "春の風が吹く,[0.5]\n空を見上げて");

  await page.locator('.tab[data-tab="sections"]').click();
  await page.locator("#start").fill("00:00");
  await page.locator("#end").fill("00:04");
  await page.locator("#sectionname").fill("サビ");
  await page.locator("#savesection").click();
  await page.getByText("サビ", { exact: true }).waitFor({ state: "visible" });

  await page.locator('.tab[data-tab="markers"]').click();
  await page.locator("#addmark").click();
  await page.getByText(/目印/).first().waitFor({ state: "visible" });

  await page.locator('.tab[data-tab="scores"]').click();
  await page.locator("#scoreFiles").setInputFiles({
    name: "sample-score.png",
    mimeType: "image/png",
    buffer: makePng(),
  });
  await page.locator("#scorecards .scorecard").waitFor({ state: "visible" });

  const timeInput = page.locator("#scorecards .score-time-editor input").first();
  await timeInput.fill("00:01");
  await timeInput.press("Tab");
  await page.waitForFunction(async () => {
    const open = indexedDB.open("chorus-lab");
    const db = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const tx = db.transaction("scores", "readonly");
    const data = await new Promise((resolve, reject) => {
      const get = tx.objectStore("scores").getAll();
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
    });
    db.close();
    return data.length === 1 && data[0].displayAt === 1;
  });

  await page.locator("#scorecards .score-actions button").filter({ hasText: "トリミング" }).first().click();
  await page.locator("#cropDialog[open]").waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#cropSource").naturalWidth === 96);
  const cropBox = await page.locator("#cropStage").boundingBox();
  assert.ok(cropBox);
  await page.mouse.move(cropBox.x + cropBox.width * 0.15, cropBox.y + cropBox.height * 0.15);
  await page.mouse.down();
  await page.mouse.move(cropBox.x + cropBox.width * 0.85, cropBox.y + cropBox.height * 0.85);
  await page.mouse.up();
  await page.locator("#saveCrop").click();
  await page.locator("#cropDialog[open]").waitFor({ state: "hidden" });

  const storedScores = await readStore(page, "scores");
  assert.equal(storedScores.length, 1);
  assert.ok(storedScores[0].displayBlob && storedScores[0].displayBlob.size > 0);

  await page.locator("#eqOpen").click();
  await page.locator('[data-eq-preset="tenor"]').click();
  await page.locator("#eqClose").click();
  storedSongs = await readStore(page, "songs");
  assert.equal(storedSongs[0].equalizer.preset, "tenor");

  await page.locator("#metroOpen").click();
  await page.locator("#metroEnabled").check();
  await page.locator("#metroBpm").fill("120");
  await page.locator("#metroTest").click();
  await page.locator("#metroClose").click();
  storedSongs = await readStore(page, "songs");
  assert.equal(storedSongs[0].metronome.bpm, 120);
  assert.equal(storedSongs[0].metronome.enabled, true);

  await page.locator("#enterPlayMode").click();
  await page.locator("#playMode").waitFor({ state: "visible" });
  await page.locator("#simpleModeToggle").click();
  assert.equal(await page.locator("body").evaluate((body) => body.classList.contains("simple-mode-active")), true);
  await page.locator("#playExit").click();

  await page.locator("#backup").click();
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#export").click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /^chorus-backup-.*\.json$/);
  await page.locator("#closeBackup").click();

  await page.locator("#openVideoExport").click();
  const exportCheck = await page.evaluate(() => ({
    formats: Array.from(document.querySelector("#videoFormat").options).map((option) => option.value),
    enabled: !document.querySelector("#startVideoExport").disabled,
  }));
  assert.equal(exportCheck.enabled, exportCheck.formats.length > 0
    && typeof MediaRecorder === "function"
    && typeof HTMLCanvasElement.prototype.captureStream === "function"
    && typeof (window.AudioContext || window.webkitAudioContext)?.prototype?.createMediaStreamDestination === "function"
    && typeof window.MediaStream === "function");
  await page.locator("#closeVideoExport").click();

  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistrations()).length > 0);
  assert.deepEqual(pageErrors, [], "Unexpected browser errors: " + pageErrors.join("; "));
  console.log(JSON.stringify({
    result: "passed",
    viewport: "390x844 WebKit mobile emulation",
    capabilities,
    videoExport: exportCheck,
    checked: ["audio import/play/pause", "speed", "inline lyrics", "manual sync", "IndexedDB reload", "sections", "markers", "score upload/schedule/crop", "EQ", "metronome", "play/simple mode", "JSON download", "video capability detection", "service worker"],
  }));
  await context.close();
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
