// @effect-diagnostics nodeBuiltinImport:off - Effect's crypto has no X25519, HKDF-Expand or AES-GCM.
// RFC 9180 HPKE base mode, DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-128-GCM, single shot.
// A Boat guest seals its one-time pairing credential to the controller's ephemeral key, so Boat's
// command history only ever records ciphertext.
import * as NodeCrypto from "node:crypto";

import * as Schema from "effect/Schema";

const KEM_ID = 0x0020;
const KDF_ID = 0x0001;
const AEAD_ID = 0x0001;
const N_SECRET = 32;
const N_K = 16;
const N_N = 12;
const VERSION_LABEL = Buffer.from("HPKE-v1");
const KEM_SUITE = Buffer.concat([Buffer.from("KEM"), i2osp(KEM_ID, 2)]);
const HPKE_SUITE = Buffer.concat([
  Buffer.from("HPKE"),
  i2osp(KEM_ID, 2),
  i2osp(KDF_ID, 2),
  i2osp(AEAD_ID, 2),
]);

/** Binds every pairing envelope to this purpose; a ciphertext made for anything else fails to open. */
const BOAT_PAIRING_SEAL_INFO = Buffer.from("t3code boat pairing v1");

function i2osp(value: number, length: number) {
  const out = Buffer.alloc(length);
  out.writeUIntBE(value, 0, length);
  return out;
}

function extract(salt: Buffer, ikm: Buffer) {
  return NodeCrypto.createHmac("sha256", salt.length === 0 ? Buffer.alloc(32) : salt)
    .update(ikm)
    .digest();
}

function expand(prk: Buffer, info: Buffer, length: number) {
  const blocks: Array<Buffer> = [];
  let previous = Buffer.alloc(0);
  for (let counter = 1; Buffer.concat(blocks).length < length; counter++) {
    previous = NodeCrypto.createHmac("sha256", prk)
      .update(Buffer.concat([previous, info, Buffer.from([counter])]))
      .digest();
    blocks.push(previous);
  }
  return Buffer.concat(blocks).subarray(0, length);
}

const labeledExtract = (suite: Buffer, salt: Buffer, label: string, ikm: Buffer) =>
  extract(salt, Buffer.concat([VERSION_LABEL, suite, Buffer.from(label), ikm]));

const labeledExpand = (suite: Buffer, prk: Buffer, label: string, info: Buffer, length: number) =>
  expand(
    prk,
    Buffer.concat([i2osp(length, 2), VERSION_LABEL, suite, Buffer.from(label), info]),
    length,
  );

const rawPublicKey = (key: NodeCrypto.KeyObject) =>
  Buffer.from(key.export({ format: "jwk" }).x ?? "", "base64url");

const importPublicKey = (raw: Buffer) =>
  NodeCrypto.createPublicKey({
    key: { kty: "OKP", crv: "X25519", x: raw.toString("base64url") },
    format: "jwk",
  });

const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");

/** Imports a raw 32-byte X25519 private key; tests use it for RFC vectors. */
export const importPrivateKey = (raw: Buffer) =>
  NodeCrypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, raw]),
    format: "der",
    type: "pkcs8",
  });

function keySchedule(sharedSecret: Buffer, info: Buffer) {
  const pskIdHash = labeledExtract(HPKE_SUITE, Buffer.alloc(0), "psk_id_hash", Buffer.alloc(0));
  const infoHash = labeledExtract(HPKE_SUITE, Buffer.alloc(0), "info_hash", info);
  const context = Buffer.concat([Buffer.from([0x00]), pskIdHash, infoHash]);
  const secret = labeledExtract(HPKE_SUITE, sharedSecret, "secret", Buffer.alloc(0));
  return {
    key: labeledExpand(HPKE_SUITE, secret, "key", context, N_K),
    nonce: labeledExpand(HPKE_SUITE, secret, "base_nonce", context, N_N),
  };
}

function kemSharedSecret(dh: Buffer, enc: Buffer, recipient: Buffer) {
  const prk = labeledExtract(KEM_SUITE, Buffer.alloc(0), "eae_prk", dh);
  return labeledExpand(KEM_SUITE, prk, "shared_secret", Buffer.concat([enc, recipient]), N_SECRET);
}

export interface SealKeyPair {
  /** Raw X25519 public key, base64url; safe to pass through Boat. */
  readonly publicKey: string;
  readonly privateKey: NodeCrypto.KeyObject;
}

export function generateSealKeyPair(): SealKeyPair {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("x25519");
  return { publicKey: rawPublicKey(publicKey).toString("base64url"), privateKey };
}

export const SealedEnvelope = Schema.Struct({
  v: Schema.Literal(1),
  enc: Schema.String,
  ct: Schema.String,
});
export type SealedEnvelope = typeof SealedEnvelope.Type;

const RAW_KEY = /^[A-Za-z0-9_-]{43}$/;

export function sealTo(
  recipientPublicKey: string,
  plaintext: Buffer,
  options?: {
    readonly info?: Buffer;
    readonly aad?: Buffer;
    readonly ephemeral?: NodeCrypto.KeyObject;
  },
): SealedEnvelope {
  if (!RAW_KEY.test(recipientPublicKey)) throw new Error("Invalid recipient key.");
  const recipient = Buffer.from(recipientPublicKey, "base64url");
  const ephemeral = options?.ephemeral ?? NodeCrypto.generateKeyPairSync("x25519").privateKey;
  const enc = rawPublicKey(NodeCrypto.createPublicKey(ephemeral));
  const dh = NodeCrypto.diffieHellman({
    privateKey: ephemeral,
    publicKey: importPublicKey(recipient),
  });
  const { key, nonce } = keySchedule(
    kemSharedSecret(dh, enc, recipient),
    options?.info ?? BOAT_PAIRING_SEAL_INFO,
  );
  const cipher = NodeCrypto.createCipheriv("aes-128-gcm", key, nonce);
  cipher.setAAD(options?.aad ?? Buffer.alloc(0));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { v: 1, enc: enc.toString("base64url"), ct: ct.toString("base64url") };
}

/** Throws on any tampering, a wrong key, or a different `info`. */
export function openSealed(
  privateKey: NodeCrypto.KeyObject,
  envelope: SealedEnvelope,
  options?: { readonly info?: Buffer; readonly aad?: Buffer },
): Buffer {
  if (!RAW_KEY.test(envelope.enc)) throw new Error("Invalid envelope.");
  const enc = Buffer.from(envelope.enc, "base64url");
  const ct = Buffer.from(envelope.ct, "base64url");
  if (ct.length < 16) throw new Error("Invalid envelope.");
  const recipient = rawPublicKey(NodeCrypto.createPublicKey(privateKey));
  const dh = NodeCrypto.diffieHellman({ privateKey, publicKey: importPublicKey(enc) });
  const { key, nonce } = keySchedule(
    kemSharedSecret(dh, enc, recipient),
    options?.info ?? BOAT_PAIRING_SEAL_INFO,
  );
  const decipher = NodeCrypto.createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAAD(options?.aad ?? Buffer.alloc(0));
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
}

/** What a guest seals: the ordinary one-time credential plus what the controller checks. */
export const SealedPairingCredential = Schema.Struct({
  id: Schema.String,
  credential: Schema.String,
  expiresAt: Schema.String,
});
export type SealedPairingCredential = typeof SealedPairingCredential.Type;
