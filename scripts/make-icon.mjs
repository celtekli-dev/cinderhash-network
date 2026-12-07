/**
 * Generates build/icon.png (1024×1024, transparent) from the SVG below.
 * No image library needed: the installed Electron renders the SVG offscreen
 * and we save the captured frame.
 *
 *   pnpm exec electron scripts/make-icon.mjs            → build/icon.png
 *   pnpm exec electron scripts/make-icon.mjs --sheet=x  → also writes x/icon-sheet.png
 *                                                         (16–128 px on dark, light and blue, for review)
 *
 * The mark: a glowing coal (ember gradient) with a dark hash cut into it,
 * "cinder" + "hash". Bold strokes and few details so it still reads at 16 px
 * in the Windows tray. Same geometry as src/renderer/src/components/ui/ember-mark.tsx
 * (that one uses a 64-unit viewBox: divide these numbers by 16).
 */
import { app, BrowserWindow } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(root, "build/icon.png");
const SIZE = 1024;
// Windows clamps windows to the screen, so render 512 CSS px at 2× device scale.
const SCALE = 2;

export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="${SIZE / SCALE}" height="${SIZE / SCALE}" style="display:block">
  <defs>
    <radialGradient id="coal" cx="40%" cy="36%" r="70%">
      <stop offset="0" stop-color="#ffb27a"/>
      <stop offset="0.45" stop-color="#ff6a3d"/>
      <stop offset="1" stop-color="#e23a6e"/>
    </radialGradient>
  </defs>
  <circle cx="512" cy="512" r="448" fill="url(#coal)"/>
  <g stroke="#17131a" stroke-width="80" stroke-linecap="round" fill="none">
    <path d="M424 248 L360 776"/>
    <path d="M664 248 L600 776"/>
    <path d="M232 416 L792 416"/>
    <path d="M216 624 L776 624"/>
  </g>
</svg>`;

const page = (body, background = "transparent") =>
  `data:text/html;charset=utf-8,${encodeURIComponent(
    `<!doctype html><html><head><style>html,body{margin:0;background:${background};overflow:hidden}</style></head><body>${body}</body></html>`,
  )}`;

async function capture(url, width, height, transparent, scale) {
  const win = new BrowserWindow({
    width,
    height,
    useContentSize: true,
    show: false,
    frame: false,
    transparent,
    backgroundColor: transparent ? "#00000000" : "#ffffff",
    webPreferences: { offscreen: { deviceScaleFactor: scale } },
  });
  try {
    await win.loadURL(url);
    // Give the compositor a moment to produce a frame.
    await new Promise((r) => setTimeout(r, 400));
    const image = await win.webContents.capturePage({ x: 0, y: 0, width, height });
    return image;
  } finally {
    win.destroy();
  }
}

/** Review sheet: the generated PNG downscaled the way Windows will show it. */
function sheetHtml() {
  const sizes = [16, 20, 24, 32, 48, 64, 128];
  const src = pathToFileURL(output).href;
  const row = (bg) =>
    `<div style="display:flex;align-items:center;gap:20px;padding:20px;background:${bg}">${sizes
      .map((s) => `<img src="${src}" width="${s}" height="${s}">`)
      .join("")}</div>`;
  return `<!doctype html><html><body style="margin:0;background:#fff">${row("#17131a")}${row("#f3f3f3")}${row("#0078d4")}</body></html>`;
}

// Each capture destroys its window; without this listener Electron would quit
// as soon as the first one closes and abort the next capture.
app.on("window-all-closed", () => {});

app.whenReady().then(async () => {
  try {
    const icon = await capture(page(ICON_SVG), SIZE / SCALE, SIZE / SCALE, true, SCALE);
    const { width, height } = icon.getSize();
    if (width !== SIZE || height !== SIZE) throw new Error(`unexpected capture size ${width}×${height}`);
    // Sanity check: the corner must be fully transparent.
    const cornerAlpha = icon.toBitmap()[3];
    if (cornerAlpha !== 0) throw new Error(`background is not transparent (corner alpha ${cornerAlpha})`);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, icon.toPNG());
    console.log(`wrote ${output}`);

    const sheetArg = process.argv.find((a) => a.startsWith("--sheet="));
    if (sheetArg) {
      const dir = resolve(sheetArg.slice("--sheet=".length));
      mkdirSync(dir, { recursive: true });
      const sheetFile = resolve(dir, "icon-sheet.html");
      writeFileSync(sheetFile, sheetHtml());
      const sheet = await capture(pathToFileURL(sheetFile).href, 520, 520, false, 1);
      writeFileSync(resolve(dir, "icon-sheet.png"), sheet.toPNG());
      console.log(`wrote ${resolve(dir, "icon-sheet.png")}`);
    }
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
