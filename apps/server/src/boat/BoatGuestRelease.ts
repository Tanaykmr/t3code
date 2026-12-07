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
  version: "0.1.12-talos.1",
  url: "https://github.com/Tanaykmr/t3code/releases/download/talos-guest-v0.1.12-talos.1/t3-0.1.12-talos.1-linux-x64.tar.gz",
  sha256: "dc11483020dc2f7e3aa66e7e43974b4ea7e1774c6358322a945fb84c3461a197",
};
