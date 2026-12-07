import { describe, expect, it } from "vite-plus/test";

import { resolveEnvironmentIdentification } from "./SidebarStageBackdrop";

describe("resolveEnvironmentIdentification", () => {
  it("shows the channel art when the theme has none", () => {
    expect(
      resolveEnvironmentIdentification({
        stageLabel: "Nightly",
        mode: "artwork",
        themeArtwork: null,
      }),
    ).toEqual({ backdrop: "nightly", pillLabel: null });
    expect(
      resolveEnvironmentIdentification({
        stageLabel: "Latest",
        mode: "artwork",
        themeArtwork: null,
      }),
    ).toEqual({ backdrop: null, pillLabel: null });
  });

  it("shows the theme's art by default and keeps a differing channel identifiable", () => {
    expect(
      resolveEnvironmentIdentification({ stageLabel: "Dev", mode: "artwork", themeArtwork: "dev" }),
    ).toEqual({ backdrop: "dev", pillLabel: null });
    expect(
      resolveEnvironmentIdentification({
        stageLabel: "Nightly",
        mode: "artwork",
        themeArtwork: "dev",
      }),
    ).toEqual({ backdrop: "dev", pillLabel: "Nightly" });
    expect(
      resolveEnvironmentIdentification({
        stageLabel: "Latest",
        mode: "artwork",
        themeArtwork: "nightly",
      }),
    ).toEqual({ backdrop: "nightly", pillLabel: null });
  });

  it("lets an explicit choice override the theme's art", () => {
    expect(
      resolveEnvironmentIdentification({
        stageLabel: "Dev",
        mode: "nightly-artwork",
        themeArtwork: "dev",
      }),
    ).toEqual({ backdrop: "nightly", pillLabel: null });
    expect(
      resolveEnvironmentIdentification({
        stageLabel: "Dev",
        mode: "pill",
        themeArtwork: "nightly",
      }),
    ).toEqual({ backdrop: null, pillLabel: "Dev" });
    expect(
      resolveEnvironmentIdentification({
        stageLabel: "Dev",
        mode: "none",
        themeArtwork: "nightly",
      }),
    ).toEqual({ backdrop: null, pillLabel: null });
  });
});
