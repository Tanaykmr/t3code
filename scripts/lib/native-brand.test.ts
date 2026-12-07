import { expect, it } from "vite-plus/test";

import { isTalosBuild } from "./native-brand.ts";

it.each(["talos", "Talos", "  TALOS\t"])("recognizes the Talos brand from %j", (value) => {
  expect(isTalosBuild(value)).toBe(true);
});

it.each([undefined, "", " \t "])(
  "keeps the compatibility identity for a blank value (%j)",
  (value) => {
    expect(isTalosBuild(value)).toBe(false);
  },
);

it("rejects a mistyped brand instead of silently using the compatibility identity", () => {
  expect(() => isTalosBuild("Talso")).toThrow(
    'Invalid T3CODE_NATIVE_BRAND: use "talos" or leave it blank.',
  );
});
