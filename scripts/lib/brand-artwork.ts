// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - Standalone Node icon exporter.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import sharp from "sharp";

import { BRAND_ASSET_PATHS, type WebAssetBrand } from "./brand-assets.ts";

const ROOT = NodePath.resolve(import.meta.dirname, "../..");

const PALETTES = {
  development: { top: "#21668D", base: "#18486D", grid: "#A5D8F8" },
  nightly: { top: "#333D67", base: "#21284B", grid: "#B1C2F3" },
  production: { top: "#1B4D73", base: "#102C49", grid: "#91D8F4" },
} as const satisfies Record<WebAssetBrand, { top: string; base: string; grid: string }>;

const MARK_INK = "#F0FAFF";

export type IconOutputs = ReadonlyMap<string, string | Buffer>;
export type DrawMark = (x: number, y: number, size: number, fill?: string) => string;

export async function loadMark(): Promise<DrawMark> {
  const source = await NodeFSP.readFile(
    NodePath.resolve(ROOT, BRAND_ASSET_PATHS.talosMarkSvg),
    "utf8",
  );
  const path = source.match(/<path [^>]* d="([^"]+)"/)?.[1];
  if (!path) throw new Error(`Missing Talos mark path in ${BRAND_ASSET_PATHS.talosMarkSvg}.`);
  return (x, y, size, fill = MARK_INK) =>
    `<path fill="${fill}" d="${path}" transform="translate(${x} ${y}) scale(${size / 64})"/>`;
}

export const svg = (body: string, size = 128) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128">\n${body}\n</svg>\n`;

export const rasterize = (source: string, size: number) =>
  sharp(Buffer.from(source), { density: (72 * size) / 128 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();

export function drawGrid(x: number, y: number, width: number, height: number, ink: string) {
  const lines = [];
  for (let dx = 0; dx <= width; dx += 16) lines.push(`M${x + dx} ${y}v${height}`);
  for (let dy = 0; dy <= height; dy += 16) lines.push(`M${x} ${y + dy}h${width}`);
  return `<path d="${lines.join("")}" fill="none" stroke="${ink}" stroke-width=".5" stroke-opacity=".2"/>`;
}

export function drawIconBackground(brand: WebAssetBrand, style: "detailed" | "simple" | "flat") {
  const { top, base, grid } = PALETTES[brand];
  if (style === "flat") return `<rect width="128" height="128" fill="${base}"/>`;

  return `<defs>
  <linearGradient id="ink" x2="0" y2="1" gradientUnits="objectBoundingBox">
    <stop stop-color="${top}"/>
    <stop offset="1" stop-color="${base}"/>
  </linearGradient>
</defs>
<rect width="128" height="128" fill="url(#ink)"/>
${
  style === "detailed"
    ? `${drawGrid(0, 0, 128, 128, grid)}
<path d="M16 23V16H23M105 16H112V23M112 105V112H105M23 112H16V105"
  fill="none" stroke="${grid}" stroke-opacity=".78" stroke-width="1.25"/>`
    : ""
}`;
}

export function drawAppIcon(
  brand: WebAssetBrand,
  mark: DrawMark,
  style: "macos" | "rounded" | "square",
  detail: boolean,
) {
  const inset = style === "macos" ? 12.5 : 0;
  const bodySize = 128 - 2 * inset;
  const radius = style === "macos" ? 22 : style === "rounded" ? 24 : 0;
  const shadow =
    style === "macos"
      ? `<defs><filter id="shadow"><feGaussianBlur stdDeviation="2.5"/></filter></defs>
<rect x="${inset}" y="${inset + 2}" width="${bodySize}" height="${bodySize}" rx="${radius}"
  opacity=".35" filter="url(#shadow)"/>`
      : "";
  const artwork = `${drawIconBackground(brand, detail ? "detailed" : "simple")}\n${
    detail ? mark(15, 15, 98) : mark(4, 4, 120)
  }`;
  return svg(`${shadow}
<defs><clipPath id="tile"><rect x="${inset}" y="${inset}" width="${bodySize}" height="${bodySize}"
  rx="${radius}"/></clipPath></defs>
<g clip-path="url(#tile)">
  <g transform="translate(${inset} ${inset}) scale(${bodySize / 128})">${artwork}</g>
</g>`);
}

export async function applyIconOutputs(outputs: IconOutputs, check: boolean) {
  const stale = [];
  for (const [relativePath, contents] of outputs) {
    const target = NodePath.resolve(ROOT, relativePath);
    const expected = typeof contents === "string" ? Buffer.from(contents) : contents;
    const current = await NodeFSP.readFile(target).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    });
    if (current?.equals(expected)) continue;
    stale.push(relativePath);
    if (!check) {
      const temporary = `${target}.${process.pid}.tmp`;
      try {
        await NodeFSP.writeFile(temporary, expected);
        await NodeFSP.rename(temporary, target);
      } finally {
        await NodeFSP.rm(temporary, { force: true });
      }
    }
  }
  if (check && stale.length > 0) {
    throw new Error(`Stale generated Talos assets:\n${stale.join("\n")}`);
  }
  console.log(
    check
      ? `All ${outputs.size} generated Talos assets are current.`
      : `Updated ${stale.length} of ${outputs.size} generated Talos assets.`,
  );
}
