#!/usr/bin/env node

import * as NodeUtil from "node:util";

import { renderAndroidIcons } from "./export-android-icons.ts";
import {
  applyIconOutputs,
  drawAppIcon,
  drawGrid,
  drawIconBackground,
  type DrawMark,
  loadMark,
  rasterize,
  svg,
} from "./lib/brand-artwork.ts";
import {
  BRAND_ASSET_PATHS,
  DEVELOPMENT_PUBLIC_ICON_OVERRIDES,
  type WebAssetBrand,
} from "./lib/brand-assets.ts";
import { encodePngIco, readPngDimensions, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const PATHS = BRAND_ASSET_PATHS;
const VARIANTS = {
  development: {
    composer: PATHS.developmentIconComposerProject,
    ios: PATHS.developmentIosIconPng,
    macos: PATHS.developmentDesktopIconPng,
    linux: PATHS.developmentUniversalIconPng,
    windows: PATHS.developmentWindowsIconIco,
    faviconIco: PATHS.developmentWebFaviconIco,
    favicon16: PATHS.developmentWebFavicon16Png,
    favicon32: PATHS.developmentWebFavicon32Png,
    appleTouch: PATHS.developmentWebAppleTouchIconPng,
    web192: PATHS.developmentWebIcon192Png,
    web512: PATHS.developmentWebIcon512Png,
  },
  nightly: {
    composer: PATHS.nightlyIconComposerProject,
    ios: PATHS.nightlyIosIconPng,
    macos: PATHS.nightlyMacIconPng,
    linux: PATHS.nightlyLinuxIconPng,
    windows: PATHS.nightlyWindowsIconIco,
    faviconIco: PATHS.nightlyWebFaviconIco,
    favicon16: PATHS.nightlyWebFavicon16Png,
    favicon32: PATHS.nightlyWebFavicon32Png,
    appleTouch: PATHS.nightlyWebAppleTouchIconPng,
    web192: PATHS.nightlyWebIcon192Png,
    web512: PATHS.nightlyWebIcon512Png,
  },
  production: {
    composer: PATHS.productionIconComposerProject,
    ios: PATHS.productionIosIconPng,
    macos: PATHS.productionMacIconPng,
    linux: PATHS.productionLinuxIconPng,
    windows: PATHS.productionWindowsIconIco,
    faviconIco: PATHS.productionWebFaviconIco,
    favicon16: PATHS.productionWebFavicon16Png,
    favicon32: PATHS.productionWebFavicon32Png,
    appleTouch: PATHS.productionWebAppleTouchIconPng,
    web192: PATHS.productionWebIcon192Png,
    web512: PATHS.productionWebIcon512Png,
  },
} as const;

function iconComposerProject() {
  const position = { scale: 8, "translation-in-points": [0, 0] };
  const project = {
    fill: { solid: "display-p3:0.06400,0.17100,0.28600,1.00000" },
    groups: [
      {
        layers: [
          { "image-name": "text.svg", name: "Talos mark", glass: false, position },
          { "image-name": "background.svg", name: "Blueprint", glass: false, position },
        ],
      },
    ],
    "supported-platforms": { circles: ["watchOS"], squares: "shared" },
  };
  return `${JSON.stringify(project, null, 2)
    .replaceAll(/\[\s+0,\s+0\s+\]/g, "[0, 0]")
    .replace(/\[\s+"watchOS"\s+\]/, '["watchOS"]')}\n`;
}

async function renderVariant(brand: WebAssetBrand, mark: DrawMark) {
  const paths = VARIANTS[brand];
  const square = drawAppIcon(brand, mark, "square", true);
  const rounded = drawAppIcon(brand, mark, "rounded", true);
  const icoImages = await Promise.all(
    WINDOWS_ICON_SIZES.map(async (size) => {
      const contents = await rasterize(drawAppIcon(brand, mark, "rounded", size >= 48), size);
      const { width, height } = readPngDimensions(contents);
      if (width !== size || height !== size)
        throw new Error(`Expected a ${size}px icon rendition.`);
      return { size, contents };
    }),
  );
  const [favicon16, , favicon32] = icoImages;
  if (!favicon16 || !favicon32) throw new Error("Missing favicon renditions.");

  return new Map<string, string | Buffer>([
    [`${paths.composer}/icon.json`, iconComposerProject()],
    [`${paths.composer}/Assets/text.svg`, svg(mark(15, 15, 98))],
    [`${paths.composer}/Assets/background.svg`, svg(drawIconBackground(brand, "detailed"))],
    [paths.ios, await rasterize(square, 1024)],
    [paths.macos, await rasterize(drawAppIcon(brand, mark, "macos", true), 1024)],
    [paths.linux, await rasterize(rounded, 1024)],
    [paths.windows, encodePngIco(icoImages)],
    [paths.faviconIco, encodePngIco([favicon16, favicon32])],
    [paths.favicon16, favicon16.contents],
    [paths.favicon32, favicon32.contents],
    [paths.appleTouch, await rasterize(square, 180)],
    [paths.web192, await rasterize(square, 192)],
    [paths.web512, await rasterize(square, 512)],
  ]);
}

function dmgArtwork(mark: DrawMark, nightly: boolean) {
  const base = nightly ? "#20294A" : "#102C49";
  const highlight = nightly ? "#414F7D" : "#1B5077";
  const ink = nightly ? "#DAE0FF" : "#E5F5FF";
  const accent = nightly ? "#B6C4F4" : "#A4DDF7";
  return `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="864" viewBox="0 0 640 432">
  <defs>
    <radialGradient id="blueprint" cy=".3" r=".76">
      <stop stop-color="${highlight}"/>
      <stop offset="1" stop-color="${base}"/>
    </radialGradient>
  </defs>
  <rect width="640" height="432" fill="url(#blueprint)"/>
  ${drawGrid(24, 57, 592, 320, accent)}
  <path d="M24 70V57H38M602 57H616V70M616 364V377H602M38 377H24V364"
    fill="none" stroke="${accent}" stroke-opacity=".68"/>
  ${mark(31, 19, 26, ink)}
  <g fill="${ink}" font-family="Helvetica, Arial, sans-serif">
    <text x="64" y="38" font-size="17" font-weight="700">Talos</text>
    <text x="609" y="37" fill="${accent}" font-size="10" text-anchor="end">${nightly ? "NIGHTLY" : "INSTALLER"}</text>
    <text x="320" y="109" font-size="23" font-weight="700" text-anchor="middle">Drag Talos into Applications.</text>
    <text x="320" y="360" font-size="12" text-anchor="middle">Once copied, open it from Applications.</text>
  </g>
  <path d="M270 213H370M355 201L370 213L355 225" fill="none" stroke="${accent}" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
}

async function exportBrandIcons(check: boolean) {
  const mark = await loadMark();
  const generated = new Map<string, string | Buffer>([
    [PATHS.productionLogoSvg, drawAppIcon("production", mark, "rounded", true)],
    ["apps/desktop/resources/dmg/dmg-background-latest.svg", dmgArtwork(mark, false)],
    ["apps/desktop/resources/dmg/dmg-background-nightly.svg", dmgArtwork(mark, true)],
    ...(await renderAndroidIcons(mark)),
  ]);
  for (const brand of ["development", "nightly", "production"] as const) {
    for (const [path, contents] of await renderVariant(brand, mark)) {
      generated.set(path, contents);
    }
  }
  for (const { sourceRelativePath, targetRelativePath } of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
    const contents = generated.get(sourceRelativePath);
    if (!contents) throw new Error(`Missing generated icon ${sourceRelativePath}.`);
    generated.set(targetRelativePath, contents);
  }
  await applyIconOutputs(generated, check);
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: { check: { type: "boolean", default: false } },
  });
  await exportBrandIcons(values.check);
}
