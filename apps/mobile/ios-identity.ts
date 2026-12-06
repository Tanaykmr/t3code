import { isTalosBuild, TALOS } from "../../scripts/lib/native-brand.ts";

export function resolveIosIdentity(
  env: Readonly<Record<string, string | undefined>>,
  defaultBundleIdentifier: string,
) {
  const isTalos = isTalosBuild(env.T3CODE_NATIVE_BRAND);
  const isPersonalTeam = env.T3CODE_IOS_PERSONAL_TEAM === "1";
  const override =
    env.T3CODE_IOS_BUNDLE_ID?.trim() ||
    (isPersonalTeam ? env.T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID?.trim() : undefined);
  if (isPersonalTeam && !isTalos && !override) {
    throw new Error("Personal Team builds require T3CODE_IOS_BUNDLE_ID.");
  }
  if (override && !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(override)) {
    throw new Error("Set the iOS bundle ID to a reverse-DNS identifier such as com.example.talos.");
  }
  if (isTalos && override && /^com\.t3tools\.t3code(?:\.|$)/i.test(override)) {
    throw new Error("Talos cannot use a T3 Code bundle ID.");
  }

  return {
    isTalos,
    isPersonalTeam,
    bundleIdentifier: override || (isTalos ? TALOS.bundleId : defaultBundleIdentifier),
    appleTeamId: env.T3CODE_IOS_TEAM_ID?.trim() || (isTalos ? undefined : "ARK85ZXQ4Z"),
    updatesEnabled: !isTalos && env.T3CODE_MOBILE_UPDATES_ENABLED !== "0",
  };
}
