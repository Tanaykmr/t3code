export const TALOS = {
  name: "Talos",
  bundleId: "com.tanaykmr.talos",
  scheme: "talos",
  homeDirectoryName: ".talos",
  electronProfileName: "talos",
} as const;

export function isTalosBuild(value: string | undefined): boolean {
  const brand = value?.trim().toLowerCase();
  if (!brand) return false;
  if (brand === TALOS.scheme) return true;
  throw new Error(`Invalid T3CODE_NATIVE_BRAND: use "${TALOS.scheme}" or leave it blank.`);
}
