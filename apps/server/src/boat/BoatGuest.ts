// Installs this fork's server on an owned Boat sandbox through fixed commands, publishes its
// loopback port, and mints sealed pairing credentials. See docs/architecture/boat.md.
import { EnvironmentId } from "@t3tools/contracts";
import { PRODUCT_NAME } from "@t3tools/shared/productBrand";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient } from "effect/http";

import {
  BoatApi,
  type BoatApiError,
  BoatBootstrapError,
  BoatGuestActivity,
  BoatGuestBootstrap,
  type BoatGuestIdleFence,
  type BoatKey,
} from "./BoatApi.ts";
import {
  generateSealKeyPair,
  openSealed,
  SealedEnvelope,
  SealedPairingCredential,
} from "./BoatPairingSeal.ts";

export const GUEST_PORT = 3773;
export const GUEST_USER = "t3";
const GUEST_HOME = `/home/${GUEST_USER}`;
const GUEST_BASE_DIR = `${GUEST_HOME}/.t3`;
const INSTALL_ROOT = "/opt/t3";
const SERVICE = "t3-boat.service";
const BOOTSTRAP_TIMEOUT_SECONDS = 600;
const PAIR_TIMEOUT_SECONDS = 60;
const PAIRING_TTL = "5m";
/** A credential that expires sooner than this is useless to a client that still has to redeem it. */
const MIN_PAIRING_LIFETIME_MS = 30_000;

export interface BoatGuestRelease {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
}

const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
const RELEASE_URL =
  /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/releases\/download\/[A-Za-z0-9._-]+\/t3-[0-9A-Za-z.-]+-linux-x64\.tar\.gz$/;
const SHA256 = /^[a-f0-9]{64}$/;

/** Every value here becomes shell source, so only these exact shapes are accepted. */
function isValidGuestRelease(release: BoatGuestRelease): boolean {
  return (
    RELEASE_VERSION.test(release.version) &&
    RELEASE_URL.test(release.url) &&
    SHA256.test(release.sha256)
  );
}

/**
 * Runs as root from stdin. Idempotent under a lock, so a repeat after a lost reply repairs the
 * same install and starts at most one server. Prints one `T3BOAT ok <environmentId>` or
 * `T3BOAT error <step>` line and nothing secret.
 */
export function guestBootstrapScript(release: BoatGuestRelease): string {
  if (!isValidGuestRelease(release)) throw new Error("Invalid Boat guest release pin.");
  const versionDir = `${INSTALL_ROOT}/versions/${release.version}`;
  return `set -eu
umask 022
fail() { printf 'T3BOAT error %s\\n' "$1"; exit 3; }
[ "$(id -u)" = 0 ] || fail not-root
case "$(uname -m)" in x86_64 | amd64) ;; *) fail unsupported-arch ;; esac
command -v curl >/dev/null 2>&1 || fail missing-curl
command -v systemctl >/dev/null 2>&1 || fail missing-systemd
mkdir -p ${INSTALL_ROOT}/versions
exec 9>${INSTALL_ROOT}/.bootstrap.lock
flock -w 300 9 || fail locked
id -u ${GUEST_USER} >/dev/null 2>&1 || useradd --create-home --home-dir ${GUEST_HOME} --shell /bin/bash --user-group ${GUEST_USER} >/dev/null 2>&1 || fail user
install -d -o ${GUEST_USER} -g ${GUEST_USER} -m 700 ${GUEST_BASE_DIR}
if [ "$(cat ${versionDir}/.install-complete 2>/dev/null || true)" != "${release.sha256}" ]; then
  staging="$(mktemp -d ${INSTALL_ROOT}/versions/.staging-XXXXXX)"
  chmod 755 "$staging"
  trap 'rm -rf "$staging"' EXIT
  curl -fsSL --proto '=https' --retry 3 --max-time 300 -o "$staging/archive.tar.gz" '${release.url}' >/dev/null 2>&1 || fail download
  [ "$(sha256sum "$staging/archive.tar.gz" | cut -d' ' -f1)" = "${release.sha256}" ] || fail checksum
  tar -xzf "$staging/archive.tar.gz" -C "$staging" --strip-components=1 >/dev/null 2>&1 || fail extract
  rm -f "$staging/archive.tar.gz"
  [ -x "$staging/t3" ] || fail extract
  printf '%s\\n' '${release.sha256}' > "$staging/.install-complete"
  rm -rf ${versionDir}
  mv "$staging" ${versionDir}
  trap - EXIT
fi
previous="$(readlink ${INSTALL_ROOT}/current 2>/dev/null || true)"
ln -sfn ${versionDir} ${INSTALL_ROOT}/.current.next
mv -T ${INSTALL_ROOT}/.current.next ${INSTALL_ROOT}/current
unit=/etc/systemd/system/${SERVICE}
next="$(mktemp)"
cat > "$next" <<'UNIT'
[Unit]
Description=${PRODUCT_NAME} server (Boat guest)
After=network-online.target
Wants=network-online.target

[Service]
User=${GUEST_USER}
Group=${GUEST_USER}
WorkingDirectory=${GUEST_HOME}
Environment=HOME=${GUEST_HOME}
RuntimeDirectory=t3-boat
RuntimeDirectoryMode=0700
RuntimeDirectoryPreserve=yes
Environment=T3_BOAT_ACTIVITY_SOCKET=/run/t3-boat/activity.sock
ExecStart=${INSTALL_ROOT}/current/t3 serve --host 127.0.0.1 --port ${GUEST_PORT} --base-dir ${GUEST_BASE_DIR}
Restart=always
RestartSec=2
StandardOutput=null

[Install]
WantedBy=multi-user.target
UNIT
restart=false
if ! cmp -s "$next" "$unit"; then mv "$next" "$unit"; chmod 644 "$unit"; restart=true; else rm -f "$next"; fi
[ "$previous" = ${versionDir} ] || restart=true
systemctl daemon-reload >/dev/null 2>&1 || fail systemd
systemctl enable ${SERVICE} >/dev/null 2>&1 || fail systemd
if [ "$restart" = true ]; then systemctl restart ${SERVICE} >/dev/null 2>&1 || fail systemd
else systemctl start ${SERVICE} >/dev/null 2>&1 || fail systemd; fi
descriptor=
i=0
while [ "$i" -lt 120 ]; do
  descriptor="$(curl -fsS --max-time 2 http://127.0.0.1:${GUEST_PORT}/.well-known/t3/environment 2>/dev/null || true)"
  [ -n "$descriptor" ] && break
  i=$((i + 1))
  sleep 1
done
[ -n "$descriptor" ] || fail startup
id="$(printf '%s' "$descriptor" | sed -n 's/.*"environmentId":"\\([A-Za-z0-9_-]*\\)".*/\\1/p')"
[ -n "$id" ] || fail descriptor
printf 'T3BOAT ok %s\\n' "$id"
`;
}

export const GUEST_PAIR_COMMAND = `${INSTALL_ROOT}/current/t3 auth pairing create --base-dir ${GUEST_BASE_DIR} --ttl ${PAIRING_TTL} --label Boat --seal-to "$T3_BOAT_SEAL_TO"`;

const OUTCOME = /^T3BOAT (ok|error) ([A-Za-z0-9_-]{1,64})$/;

/** The last outcome line; everything else the command printed is ignored. */
export function parseBootstrapOutcome(
  stdout: string,
):
  | { readonly ok: true; readonly environmentId: string }
  | { readonly ok: false; readonly step: string } {
  const line = stdout
    .split("\n")
    .map((entry) => entry.trim())
    .reverse()
    .find((entry) => OUTCOME.test(entry));
  const match = line === undefined ? null : OUTCOME.exec(line);
  if (match === null) return { ok: false, step: "no-outcome" };
  return match[1] === "ok"
    ? { ok: true, environmentId: match[2]! }
    : { ok: false, step: match[2]! };
}

/** Boat's public URL for the guest port, reduced to an origin; anything carrying a token is refused. */
function guestOriginFromHostedUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const hostPattern = new RegExp(
    `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?-${GUEST_PORT}\\.on\\.boat\\.dev$`,
  );
  if (
    parsed.protocol !== "https:" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    (parsed.pathname !== "/" && parsed.pathname !== "") ||
    !hostPattern.test(parsed.hostname)
  ) {
    return null;
  }
  return parsed.origin;
}

const decodeIdentity = Schema.decodeUnknownEffect(Schema.Struct({ environmentId: EnvironmentId }));
const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(SealedEnvelope));
const decodeCredential = Schema.decodeUnknownOption(Schema.fromJsonString(SealedPairingCredential));
const decodeActivity = Schema.decodeUnknownOption(Schema.fromJsonString(BoatGuestActivity));

const failed = (step: string) => new BoatBootstrapError({ reason: "failed", step });

/** Only the fixed step code is logged; command output never is. */
const logFailedStep = (error: BoatBootstrapError | BoatApiError) =>
  error._tag === "BoatBootstrapError"
    ? Effect.logWarning("Boat guest step failed.").pipe(
        Effect.annotateLogs({
          "boat.guest.reason": error.reason,
          "boat.guest.step": error.step ?? "",
        }),
      )
    : Effect.void;

const make = Effect.fn("BoatGuest.make")(function* (release: BoatGuestRelease) {
  const api = yield* BoatApi;
  const http = yield* HttpClient.HttpClient;
  const script = guestBootstrapScript(release);

  /** The guest's identity as the public route reports it, fetched without following redirects. */
  const routedIdentity = (origin: string) =>
    http.get(`${origin}/.well-known/t3/environment`).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.flatMap((response) =>
        response.status === 200
          ? response.json.pipe(Effect.mapError(() => failed("route")))
          : Effect.fail(failed("route")),
      ),
      Effect.flatMap(decodeIdentity),
      Effect.timeout(Duration.seconds(10)),
      Effect.mapError(() => failed("route")),
      Effect.scoped,
      // Boat registers the route asynchronously after `host` answers.
      Effect.retry({ schedule: Schedule.spaced(Duration.seconds(2)), times: 15 }),
    );

  const ensure = Effect.fn("BoatGuest.ensure")(function* (input: {
    readonly key: BoatKey;
    readonly sandboxId: string;
    readonly expected: EnvironmentId | null;
  }) {
    const result = yield* api.exec(input.key, input.sandboxId, {
      command: "/bin/sh -s",
      user: "root",
      stdin: script,
      timeoutSeconds: BOOTSTRAP_TIMEOUT_SECONDS,
    });
    if (result.timedOut) return yield* failed("timeout");
    const outcome = parseBootstrapOutcome(result.stdout);
    if (!outcome.ok) return yield* failed(outcome.step);
    const environmentId = decodeEnvironmentId(outcome.environmentId);
    if (environmentId._tag === "None") return yield* failed("descriptor");
    if (input.expected !== null && environmentId.value !== input.expected) {
      return yield* new BoatBootstrapError({ reason: "identity-mismatch", step: "guest" });
    }
    const origin = guestOriginFromHostedUrl(
      yield* api.host(input.key, input.sandboxId, GUEST_PORT),
    );
    if (origin === null) return yield* failed("hosted-url");
    const routed = yield* routedIdentity(origin);
    if (routed.environmentId !== environmentId.value) {
      return yield* new BoatBootstrapError({ reason: "identity-mismatch", step: "route" });
    }
    return { environmentId: environmentId.value, origin };
  }, Effect.tapError(logFailedStep));

  const pair = Effect.fn("BoatGuest.pair")(function* (input: {
    readonly key: BoatKey;
    readonly sandboxId: string;
  }) {
    // A fresh key per request: a reply that arrives for an earlier request can never be opened.
    const keys = generateSealKeyPair();
    const result = yield* api.exec(input.key, input.sandboxId, {
      command: GUEST_PAIR_COMMAND,
      user: GUEST_USER,
      env: { T3_BOAT_SEAL_TO: keys.publicKey },
      timeoutSeconds: PAIR_TIMEOUT_SECONDS,
    });
    if (result.exitCode !== 0) return yield* failed("pair-command");
    const line = result.stdout.trim().split("\n").at(-1) ?? "";
    const envelope = decodeEnvelope(line);
    if (envelope._tag === "None") return yield* failed("pair-envelope");
    const opened = yield* Effect.try({
      try: () => openSealed(keys.privateKey, envelope.value).toString("utf8"),
      catch: () => failed("pair-seal"),
    });
    const payload = decodeCredential(opened);
    if (payload._tag === "None") return yield* failed("pair-payload");
    const expiresAtMs = Date.parse(payload.value.expiresAt);
    const now = yield* Clock.currentTimeMillis;
    if (!Number.isFinite(expiresAtMs) || expiresAtMs - now < MIN_PAIRING_LIFETIME_MS) {
      return yield* failed("pair-expired");
    }
    return { credential: payload.value.credential, expiresAt: payload.value.expiresAt };
  }, Effect.tapError(logFailedStep));

  const activity = Effect.fn("BoatGuest.activity")(function* (
    key: BoatKey,
    sandboxId: string,
    fence?: BoatGuestIdleFence,
  ) {
    const url = new URL("http://localhost/activity");
    if (fence !== undefined) {
      if ("reserve" in fence) {
        url.searchParams.set("reserveIdleForMs", String(fence.minimumIdleMs));
        url.searchParams.set("reservationId", fence.reserve);
      } else {
        url.searchParams.set("releaseReservationId", fence.release);
      }
    }
    const result = yield* api
      .exec(key, sandboxId, {
        command: `/usr/bin/curl --fail --silent --max-time 5 --noproxy '*' --unix-socket /run/t3-boat/activity.sock --request POST "$T3_BOAT_ACTIVITY_URL"`,
        env: { T3_BOAT_ACTIVITY_URL: url.href },
        user: "root",
        timeoutSeconds: 6,
      })
      .pipe(Effect.timeout("12 seconds"), Effect.option);
    if (Option.isNone(result) || result.value.exitCode !== 0 || result.value.timedOut) return null;
    return Option.getOrNull(decodeActivity(result.value.stdout));
  });

  return BoatGuestBootstrap.of({ available: true, ensure, pair, activity });
});

export const layer = (release: BoatGuestRelease) => Layer.effect(BoatGuestBootstrap, make(release));
