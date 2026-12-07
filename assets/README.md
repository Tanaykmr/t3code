# Talos artwork

`talos-mark.svg` is the canonical currentColor mark. `prod/logo.svg` is the full production
application icon for surfaces that use SVG. All variants use the same two-part mark; they differ
in the blueprint tile color, not the silhouette.

Run `vp run icons:export` to regenerate the tracked artwork with Sharp, or `vp run icons:check`
to check it without writing. This works on Linux and macOS without Icon Composer or Xcode.
`vp run icons:export:android` regenerates only the adaptive icon, splash, monochrome,
notification, and mobile widget artwork.

The exporter writes the layered `app-icon.icon` projects consumed by iOS, the full-bleed iOS
and PWA PNGs, rounded Linux and Windows icons, and macOS PNGs with a 100px inset on each side
of the 1024px canvas. The existing desktop build converts those Mac PNGs to ICNS with
`iconutil` and rasterizes the DMG backgrounds at 1× and 2×. Neither ICNS files nor DMG PNGs
are checked in. The tracked ICOs include 16px and 32px favicon sizes and 16–256px Windows sizes.

Android's mask supplies the icon corners. Its separate background and mark avoid an inset
inside the launcher tile; the splash image layers the same mark and tile before masking.
Production uses a solid adaptive and splash tile of `#102C49`.

The public web asset copies use the development variant; the release asset overrides select
the production or nightly Talos variants. Some historical paths retain `T3`, `black`, or
`blueprint` in the filename so packaging and browser URLs do not need to change.
