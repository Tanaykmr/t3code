import { describe, expect, it } from "vite-plus/test";

import { resolveIosIdentity } from "./ios-identity.ts";

const defaultBundleId = "com.t3tools.t3code";

describe("resolveIosIdentity", () => {
  it("leaves the default production identity alone", () => {
    expect(resolveIosIdentity({}, defaultBundleId)).toEqual({
      isTalos: false,
      isPersonalTeam: false,
      bundleIdentifier: defaultBundleId,
      appleTeamId: "ARK85ZXQ4Z",
      updatesEnabled: true,
    });
  });

  it("sets Talos defaults and ignores attempts to enable T3 updates", () => {
    expect(
      resolveIosIdentity(
        {
          T3CODE_NATIVE_BRAND: "talos",
          T3CODE_IOS_PERSONAL_TEAM: "1",
          T3CODE_IOS_TEAM_ID: " AB12CD34EF ",
          T3CODE_MOBILE_UPDATES_ENABLED: "1",
        },
        defaultBundleId,
      ),
    ).toEqual({
      isTalos: true,
      isPersonalTeam: true,
      bundleIdentifier: "com.tanaykmr.talos",
      appleTeamId: "AB12CD34EF",
      updatesEnabled: false,
    });
  });

  it("accepts a dedicated bundle ID and retains the older Personal Team override", () => {
    expect(
      resolveIosIdentity(
        { T3CODE_NATIVE_BRAND: "talos", T3CODE_IOS_BUNDLE_ID: "com.example.talos" },
        defaultBundleId,
      ),
    ).toMatchObject({ bundleIdentifier: "com.example.talos", appleTeamId: undefined });
    expect(
      resolveIosIdentity(
        {
          T3CODE_IOS_PERSONAL_TEAM: "1",
          T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: "com.example.local",
        },
        defaultBundleId,
      ).bundleIdentifier,
    ).toBe("com.example.local");
  });

  it.each([defaultBundleId, `${defaultBundleId}.dev`, "not/a/bundle"])(
    "rejects incompatible Talos bundle ID %s",
    (bundleId) => {
      expect(() =>
        resolveIosIdentity(
          { T3CODE_NATIVE_BRAND: "talos", T3CODE_IOS_BUNDLE_ID: bundleId },
          defaultBundleId,
        ),
      ).toThrow();
    },
  );
});
