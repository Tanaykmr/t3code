import { expect, it } from "vite-plus/test";

import { isTalosBuild } from "./native-brand.ts";

it.each(["talos", "Talos", "  TALOS\t"])("recognizes the Talos brand from %j", (value) => {
  expect(isTalosBuild(value)).toBe(true);
});

it.each([undefined, "", " \t "])("uses the default brand only for a blank value (%j)", (value) => {
  expect(isTalosBuild(value)).toBe(false);
});

it("rejects a mistyped brand instead of producing an upstream-branded build", () => {
  expect(() => isTalosBuild("Talso")).toThrow(
    'Invalid T3CODE_NATIVE_BRAND: use "talos" or leave it blank.',
  );
});
