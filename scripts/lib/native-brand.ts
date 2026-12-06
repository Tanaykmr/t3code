export const TALOS = {
  name: "Talos",
  bundleId: "com.tanaykmr.talos",
  scheme: "talos",
  homeDirectoryName: ".talos",
  electronProfileName: "talos",
} as const;

export function isTalosBuild(value: string | undefined): boolean {
  return value === TALOS.scheme;
}
