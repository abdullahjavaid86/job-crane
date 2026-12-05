// The Jobcrane logo, in one place: a crane hook shaped like a J, hanging from a jib, on a navy
// tile, in the dashboard's accent colours. Run `node scripts/icons.mjs` after changing it; the
// files it writes are committed, and electron-builder makes the .icns and .ico from build/icon.png.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const root = path.join(import.meta.dirname, "..");

/**
 * `tile`: the rounded navy square (app icon, favicon); without it, only the crane and hook.
 * `full`: the 1024 canvas with macOS's icon margins; otherwise cropped to the tile.
 * `mono`: black only, for macOS menu bar "template" images that the system tints.
 */
export function markSvg({ tile = true, full = false, mono = false } = {}) {
  const hook = mono ? "#000" : "url(#jc-hook)";
  const steel = mono ? "#000" : "#9db0cf";
  const jib = mono ? "#000" : "#3f5f93";
  const view = !tile ? "236 200 556 610" : full ? "0 0 1024 1024" : "100 100 824 824";
  // The jib is a truss: two rails with diagonal struts. At small sizes it reads as one bar.
  const truss = mono
    ? `<rect x="252" y="236" width="520" height="60" rx="16" fill="#000"/>`
    : `<rect x="252" y="236" width="520" height="16" rx="8" fill="${jib}"/><rect x="252" y="280" width="520" height="16" rx="8" fill="${jib}"/><path d="M268 252 L288 280 L308 252 M308 252 L328 280 L348 252 M348 252 L368 280 L388 252 M388 252 L408 280 L428 252 M428 252 L448 280 L468 252 M468 252 L488 280 L508 252 M508 252 L528 280 L548 252 M548 252 L568 280 L588 252" fill="none" stroke="${jib}" stroke-width="10" stroke-linejoin="round"/>`;
  const ground = tile
    ? `<rect x="100" y="100" width="824" height="824" rx="186" fill="url(#jc-bg)"/><rect x="100" y="100" width="824" height="824" rx="186" fill="url(#jc-glow)"/><rect x="101.5" y="101.5" width="821" height="821" rx="184.5" fill="none" stroke="#fff" stroke-opacity="0.09" stroke-width="3"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" role="img" aria-label="Jobcrane"><defs><linearGradient id="jc-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#26406a"/><stop offset="1" stop-color="#0b1424"/></linearGradient><linearGradient id="jc-hook" gradientUnits="userSpaceOnUse" x1="0" y1="440" x2="0" y2="800"><stop offset="0" stop-color="#7fa6ff"/><stop offset="1" stop-color="#4fd1a5"/></linearGradient><radialGradient id="jc-glow" cx="0.72" cy="0.18" r="0.75"><stop offset="0" stop-color="#7fa6ff" stop-opacity="0.25"/><stop offset="1" stop-color="#7fa6ff" stop-opacity="0"/></radialGradient></defs>${ground}${truss}<rect x="604" y="222" width="92" height="88" rx="20" fill="${steel}"/><path d="M650 310 V370" stroke="${steel}" stroke-width="20" stroke-linecap="round"/><path d="M604 432 H696 V612 A186 186 0 0 1 324 612 V566 L416 522 V612 A94 94 0 0 0 604 612 Z" fill="${hook}"/><circle cx="650" cy="398" r="28" fill="none" stroke="${steel}" stroke-width="18"/></svg>`;
}

/**
 * The disk image window (macOS installer): 660 × 420 points. The app icon sits at (170, 200) and the
 * Applications folder at (490, 200), matching `dmg.contents` in electron-builder.yml.
 */
export function dmgBackgroundHtml() {
  // Finder draws the icon labels in black, so the icons sit on the light palette; the brand and the
  // instruction sit in a navy band at the top, which stays visible even when Finder's toolbar and
  // status bar take up part of the window.
  return `<!doctype html><html><body style="margin:0"><div style="position:relative;width:660px;height:420px;overflow:hidden;background:linear-gradient(180deg,#f2f5fa 0%,#e4eaf4 100%);font-family:'Avenir Next','Helvetica Neue',sans-serif">
  <div style="position:absolute;left:0;right:0;top:0;height:96px;display:flex;align-items:center;justify-content:space-between;padding:0 30px;background:radial-gradient(90% 160% at 85% 0%, rgba(127,166,255,0.28), rgba(127,166,255,0) 60%),linear-gradient(160deg,#24395f 0%,#101c31 100%);color:#e6edf7">
    <div style="display:flex;align-items:center;gap:12px">
      <div style="width:36px;height:36px">${markSvg().replace("<svg ", '<svg width="100%" height="100%" ')}</div>
      <div style="font:600 24px/1 'Avenir Next Condensed','Avenir Next',sans-serif;letter-spacing:-0.01em">Jobcrane</div>
    </div>
    <div style="font:500 14px/1.3 'Avenir Next',sans-serif;color:#b9c7dd;text-align:right">Drag Jobcrane to<br>Applications to install it</div>
  </div>
  <svg style="position:absolute;left:0;top:0" width="660" height="420" viewBox="0 0 660 420">
    <defs><linearGradient id="arrow" gradientUnits="userSpaceOnUse" x1="262" y1="0" x2="400" y2="0"><stop offset="0" stop-color="#2f5496"/><stop offset="1" stop-color="#12936b"/></linearGradient></defs>
    <path d="M262 200 H 386" fill="none" stroke="url(#arrow)" stroke-width="5" stroke-linecap="round" stroke-dasharray="1 12"/>
    <path d="M380 186 L 400 200 L 380 214" fill="none" stroke="#12936b" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
</div></body></html>`;
}

if (process.argv[1] === import.meta.filename) {
  const write = (rel, text) => {
    fs.writeFileSync(path.join(root, rel), text + "\n");
    console.log(`wrote ${rel}`);
  };
  write("build/logo.svg", markSvg({ full: true }));
  write("src/dashboard/public/logo.svg", markSvg());

  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  async function draw(rel, size, svg) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px">${svg.replace("<svg ", '<svg width="100%" height="100%" ')}</div></body>`,
    );
    await page.screenshot({ path: path.join(root, rel), omitBackground: true });
    console.log(`wrote ${rel}`);
  }
  await draw("build/icon.png", 1024, markSvg({ full: true }));
  await draw("build/tray.png", 32, markSvg());
  await draw("build/trayTemplate.png", 16, markSvg({ tile: false, mono: true }));
  await draw("build/trayTemplate@2x.png", 32, markSvg({ tile: false, mono: true }));
  for (const [rel, scale] of [
    ["build/background.png", 1],
    ["build/background@2x.png", 2],
  ]) {
    const hi = await browser.newPage({
      deviceScaleFactor: scale,
      viewport: { width: 660, height: 420 },
    });
    await hi.setContent(dmgBackgroundHtml());
    await hi.screenshot({ path: path.join(root, rel) });
    await hi.close();
    console.log(`wrote ${rel}`);
  }
  await browser.close();
}
