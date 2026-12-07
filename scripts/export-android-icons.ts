#!/usr/bin/env node

import {
  applyIconOutputs,
  drawIconBackground,
  type DrawMark,
  type IconOutputs,
  loadMark,
  rasterize,
  svg,
} from "./lib/brand-artwork.ts";

const VARIANTS = {
  development: "dev",
  nightly: "nightly",
  production: "prod",
} as const;
const ADAPTIVE_SIZE = 432;
const SPLASH_SIZE = 1152;

export async function renderAndroidIcons(mark: DrawMark): Promise<IconOutputs> {
  const foreground = svg(mark(24, 24, 80, "#FFFFFF"));
  const adaptiveMark = await rasterize(foreground, ADAPTIVE_SIZE);
  const outputs = new Map<string, string | Buffer>([
    ["android-icon-foreground.png", adaptiveMark],
    ["android-icon-mark.png", adaptiveMark],
    ["android-notification-icon.png", await rasterize(svg(mark(12, 12, 104, "#FFFFFF")), 96)],
    [
      "widget/T3Mark.svg",
      `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="64" viewBox="0 0 96 64">\n${mark(16, 0, 64, "#FFFFFF")}\n</svg>\n`,
    ],
  ]);
  for (const brand of ["development", "nightly", "production"] as const) {
    const variant = VARIANTS[brand];
    const flat = brand === "production";
    const background = drawIconBackground(brand, flat ? "flat" : "detailed");
    if (!flat) {
      outputs.set(
        `android-icon-background-${variant}.png`,
        await rasterize(svg(background), ADAPTIVE_SIZE),
      );
    }
    outputs.set(
      `android-splash-icon-${variant}.png`,
      await rasterize(svg(`${background}\n${mark(24, 24, 80, "#FFFFFF")}`), SPLASH_SIZE),
    );
  }
  return new Map(
    [...outputs].map(([path, contents]) => [`apps/mobile/assets/${path}`, contents] as const),
  );
}

if (import.meta.main) {
  await applyIconOutputs(await renderAndroidIcons(await loadMark()), false);
}
