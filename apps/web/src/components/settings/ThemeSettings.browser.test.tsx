import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThemeLibrary } from "./ThemeSettings";

const themeNames = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLButtonElement>("button[aria-label^='Use ']")]
    .map((button) => button.getAttribute("aria-label")!)
    .filter((label) => label.endsWith(" theme"))
    .map((label) => label.slice("Use ".length, -" theme".length));

describe("ThemeLibrary", () => {
  it("lists themes by name and filters them as you type", async () => {
    await using screen = await render(
      <ThemeLibrary
        appearanceMode="dark"
        customThemes={[]}
        initialAppearance="dark"
        isImportOpen={false}
        onImportOpenChange={() => {}}
        refreshTheme={() => {}}
        setAppearanceMode={() => true}
        setTheme={() => true}
        setThemeHalf={() => true}
        theme="dark"
        themeHalves={null}
      />,
      { router: false },
    );

    expect(themeNames(screen.container)).toEqual([
      "T3 Code",
      "Blueprint",
      "Blueprint Light",
      "Ember",
      "Grove",
      "Iris",
      "Night Sky",
      "Ocean",
      "T3 Chat",
    ]);

    await userEvent.type(screen.getByRole("searchbox", { name: "Search themes" }), "OC");
    expect(themeNames(screen.container)).toEqual(["Ocean"]);

    await userEvent.fill(screen.getByRole("searchbox", { name: "Search themes" }), "blueprint");
    expect(themeNames(screen.container)).toEqual(["Blueprint", "Blueprint Light"]);

    await userEvent.fill(screen.getByRole("searchbox", { name: "Search themes" }), "zzz");
    await expect.element(screen.getByText(/No themes match/)).toBeVisible();
  });
});
