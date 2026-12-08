/**
 * The exact Linux server archive every new Boat guest installs. Publish it with the
 * `Boat guest release` workflow (docs/operations/boat-guest-release.md), then pin the
 * archive's URL and SHA-256 here. Null keeps Boat Create and Resume refused.
 */
export const BOAT_GUEST_RELEASE: {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
} | null = {
  version: "0.1.12-talos.2",
  url: "https://github.com/Tanaykmr/t3code/releases/download/talos-guest-v0.1.12-talos.2/t3-0.1.12-talos.2-linux-x64.tar.gz",
  sha256: "7f4e27e382dd059506b90de0d1f3773cc3b1f912abdf2a036d1a43a8ee6e9ac6",
};
