# Boat guest release

A Boat guest runs this fork's own server, so Talos clients keep boards, bots and the rest of the
fork's wire surface. Every guest installs one exact Linux x64 archive, pinned by URL and SHA-256 in
[BoatGuestRelease.ts](../../apps/server/src/boat/BoatGuestRelease.ts). A server built without a pin
refuses Boat Create and Resume. See [docs/architecture/boat.md](../architecture/boat.md) for the
design.

## Publish a new guest archive

1. Push a tag named `talos-guest-v<version>` on the commit to ship, for example
   `talos-guest-v0.1.12-talos.2`. The version must be a semver with a prerelease part.
2. The [Boat guest release](../../.github/workflows/boat-guest-release.yml) workflow stamps the
   version, builds the server bundle, the resource monitor and the single executable, packs
   `t3-<version>-linux-x64.tar.gz` with the same script as upstream releases, smoke-tests it, and
   publishes a GitHub prerelease with the archive and `SHA256SUMS`.
3. Copy the archive URL and the SHA-256 from the release notes into `BoatGuestRelease.ts` and ship
   that change. New machines and resumes install the new pin; a resumed guest restarts on it.

The repository must stay public, or the guest cannot download the archive without credentials.

## Local fallback

If Actions is unavailable, build on Linux x64 with Node 26 and `patchelf`:

```sh
node scripts/update-release-package-versions.ts 0.1.12-talos.2
vp run --filter t3 build
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml
mkdir -p /tmp/rm/linux-x64 && cp native/resource-monitor/target/release/t3-resource-monitor /tmp/rm/linux-x64/
node apps/server/scripts/cli.ts build-exe
node scripts/build-cli-archive.ts --platform linux --arch x64 --version 0.1.12-talos.2 --resource-monitor-dir /tmp/rm --output-dir release-cli
```

Then attach the archive and `sha256sum` output to a prerelease with the same tag name. Revert the
version stamp before committing.
