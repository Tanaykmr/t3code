import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () =>
    Object.fromEntries(
      [
        "APP_VARIANT",
        "T3CODE_NATIVE_BRAND",
        "T3CODE_IOS_PERSONAL_TEAM",
        "T3CODE_IOS_TEAM_ID",
        "T3CODE_MOBILE_UPDATES_ENABLED",
      ].flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]])),
    ),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["development", "com.t3tools.t3code.dev"],
  ["preview", "com.t3tools.t3code.preview"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("keeps Talos on its own scheme without T3 updates or paid-only Personal Team plugins", async () => {
  vi.stubEnv("T3CODE_NATIVE_BRAND", "talos");
  vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM", "1");
  vi.stubEnv("T3CODE_IOS_TEAM_ID", "AB12CD34EF");
  vi.stubEnv("T3CODE_MOBILE_UPDATES_ENABLED", "1");

  const config = await loadConfig("production");
  expect(config.name).toBe("Talos");
  expect(config.scheme).toBe("talos");
  expect(config.ios).toMatchObject({
    bundleIdentifier: "com.tanaykmr.talos",
    appleTeamId: "AB12CD34EF",
  });
  expect(config.ios).not.toHaveProperty("associatedDomains");
  expect(config.ios).not.toHaveProperty("entitlements");
  expect(config.updates).toEqual({ enabled: false });
  expect(config.extra?.eas).not.toHaveProperty("projectId");
  expect(
    config.plugins?.map((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin)),
  ).not.toContain("expo-notifications");
  expect(config.plugins).toContainEqual([
    "expo-sharing",
    expect.objectContaining({ ios: expect.objectContaining({ enabled: false }) }),
  ]);
});
