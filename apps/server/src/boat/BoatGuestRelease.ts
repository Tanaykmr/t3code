/**
 * The exact Linux server archive every new Boat guest installs. Publish it with the
 * `Boat guest release` workflow (docs/operations/boat-guest-release.md), then pin the
 * archive's URL and SHA-256 here. Null keeps Boat Create and Resume refused.
 */
export const BOAT_GUEST_RELEASE: {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
} | null = null;
