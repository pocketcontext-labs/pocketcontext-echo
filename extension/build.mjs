import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/icons", { recursive: true });
mkdirSync("bundle", { recursive: true });

// Copy brand-matched PocketContext Echo icons generated from ui/src/assets/brand/favicon.svg.
for (const sz of [16, 48, 128]) {
  const src = `icons/icon${sz}.png`;
  if (!existsSync(src)) {
    throw new Error(`Missing ${src}; run 'node scripts/icons.mjs' from ui/ first.`);
  }
  cpSync(src, `dist/icons/icon${sz}.png`);
}

const devHotReload = process.env.DEV_HOT_RELOAD === "1" ? "1" : "0";
const define = {
  "process.env.DEV_HOT_RELOAD": JSON.stringify(devHotReload),
};

// Build passive content script as IIFE so it never leaks globals into WhatsApp Web.
await esbuild.build({
  entryPoints: {
    content: "src/content.ts",
  },
  bundle: true,
  format: "iife",
  target: "chrome120",
  outdir: "dist",
  minifySyntax: true,
  sourcemap: false,
  define,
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
  minifySyntax: true,
  sourcemap: false,
  define,
});

/**
 * Sanitizes EXTENSION_VERSION into a Chrome MV3 manifest.version (1-4 dot-separated
 * integers 0..65535) and optional manifest.version_name when the raw version has a suffix.
 */
function resolveManifestVersion(rawEnvVersion, fallbackVersion) {
  const trimmed = String(rawEnvVersion ?? "").trim().replace(/^v/i, "");
  if (!trimmed) {
    return { version: fallbackVersion, versionName: undefined };
  }
  const match = trimmed.match(/^(\d+(?:\.\d+){0,3})/);
  if (!match) {
    return { version: fallbackVersion, versionName: trimmed };
  }
  const parts = match[1].split(".").map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 65535) : 0;
  });
  const chromeVersion = parts.join(".");
  const hasSuffix = trimmed !== chromeVersion;
  return {
    version: chromeVersion,
    versionName: hasSuffix ? trimmed : undefined,
  };
}

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
if (process.env.EXTENSION_VERSION && process.env.EXTENSION_VERSION.trim()) {
  const { version, versionName } = resolveManifestVersion(
    process.env.EXTENSION_VERSION,
    manifest.version,
  );
  manifest.version = version;
  if (versionName) {
    manifest.version_name = versionName;
  } else {
    delete manifest.version_name;
  }
}
writeFileSync("dist/manifest.json", `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
cpSync("src/popup.html", "dist/popup.html");

// Deterministic pure-Node ZIP writer (fixed DOS timestamp 1980-01-01 00:00:00, sorted POSIX paths).
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function collectFiles(rootDir, relDir = "") {
  const absDir = relDir ? join(rootDir, relDir) : rootDir;
  const entries = readdirSync(absDir, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFiles(rootDir, relPath));
    } else if (entry.isFile()) {
      out.push(relPath);
    }
  }
  return out;
}

function buildDeterministicZip(rootDir) {
  const relPaths = collectFiles(rootDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  // Fixed DOS timestamp: 1980-01-01 00:00:00
  const DOS_TIME = 0x0000;
  const DOS_DATE = 0x0021;
  const UTF8_FLAG = 0x0800;
  const UNIX_FILE_ATTR = (0o100644 << 16) >>> 0;

  for (const relPath of relPaths) {
    const raw = readFileSync(join(rootDir, relPath));
    const checksum = crc32(raw);
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;
    const nameBuf = Buffer.from(relPath, "utf8");

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DOS_TIME, 10);
    localHeader.writeUInt16LE(DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_TIME, 12);
    centralHeader.writeUInt16LE(DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(UNIX_FILE_ATTR, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(relPaths.length, 8);
  eocd.writeUInt16LE(relPaths.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

const zipPath = "bundle/extension.zip";
const zipBytes = buildDeterministicZip("dist");
if (
  zipBytes.length < 22 ||
  zipBytes.readUInt32LE(0) !== 0x04034b50 ||
  zipBytes.readUInt32LE(zipBytes.length - 22) !== 0x06054b50
) {
  throw new Error("Generated extension.zip failed basic ZIP integrity verification.");
}
writeFileSync(zipPath, zipBytes);
const zipSize = statSync(zipPath).size;
const zipSha = createHash("sha256").update(zipBytes).digest("hex");
console.log(
  `Built Chrome extension (${manifest.version_name || manifest.version}) into extension/dist/ and ${zipPath} (${zipSize} bytes, sha256=${zipSha})`,
);
