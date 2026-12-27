import * as esbuild from "esbuild";
import { cpSync, existsSync, mkdirSync } from "node:fs";

mkdirSync("dist/icons", { recursive: true });

// Copy brand-matched PocketContext Echo icons generated from ui/src/assets/brand/favicon.svg.
for (const sz of [16, 48, 128]) {
  const src = `icons/icon${sz}.png`;
  if (!existsSync(src)) {
    throw new Error(`Missing ${src}; run 'node scripts/icons.mjs' from ui/ first.`);
  }
  cpSync(src, `dist/icons/icon${sz}.png`);
}

// Build passive content script as IIFE so it never leaks globals into WhatsApp Web.
await esbuild.build({
  entryPoints: {
    content: "src/content.ts",
  },
  bundle: true,
  format: "iife",
  target: "chrome120",
  outdir: "dist",
  minify: false,
  sourcemap: false,
});

// Build service worker and popup as ESM modules.
await esbuild.build({
  entryPoints: {
    background: "src/background.ts",
    popup: "src/popup.ts",
  },
  bundle: true,
  format: "esm",
  target: "chrome120",
  outdir: "dist",
  minify: false,
  sourcemap: false,
});

cpSync("manifest.json", "dist/manifest.json");
cpSync("src/popup.html", "dist/popup.html");
console.log("Built Chrome extension into extension/dist/");
