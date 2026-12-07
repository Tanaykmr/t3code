import { describe, expect, it } from "@effect/vitest";

import { generateSealKeyPair, importPrivateKey, openSealed, sealTo } from "./BoatPairingSeal.ts";

const hex = (value: string) => Buffer.from(value, "hex");

// RFC 9180 appendix A.1.1, base mode, sequence number 0.
const VECTOR = {
  info: hex("4f6465206f6e2061204772656369616e2055726e"),
  skEm: hex("52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736"),
  pkEm: hex("37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431"),
  skRm: hex("4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8"),
  pkRm: hex("3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d"),
  pt: hex("4265617574792069732074727574682c20747275746820626561757479"),
  aad: hex("436f756e742d30"),
  ct: hex(
    "f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a",
  ),
};

describe("BoatPairingSeal", () => {
  it("matches the RFC 9180 X25519 / AES-128-GCM base-mode vector", () => {
    const envelope = sealTo(VECTOR.pkRm.toString("base64url"), VECTOR.pt, {
      info: VECTOR.info,
      aad: VECTOR.aad,
      ephemeral: importPrivateKey(VECTOR.skEm),
    });
    expect(Buffer.from(envelope.enc, "base64url")).toEqual(VECTOR.pkEm);
    expect(Buffer.from(envelope.ct, "base64url")).toEqual(VECTOR.ct);
    expect(
      openSealed(importPrivateKey(VECTOR.skRm), envelope, { info: VECTOR.info, aad: VECTOR.aad }),
    ).toEqual(VECTOR.pt);
  });

  it("round-trips with fresh keys and a fresh ephemeral per seal", () => {
    const pair = generateSealKeyPair();
    const first = sealTo(pair.publicKey, Buffer.from("secret"));
    const second = sealTo(pair.publicKey, Buffer.from("secret"));
    expect(first.enc).not.toBe(second.enc);
    expect(openSealed(pair.privateKey, first).toString()).toBe("secret");
  });

  it("rejects a tampered ciphertext, a swapped ephemeral key, another recipient and another purpose", () => {
    const pair = generateSealKeyPair();
    const envelope = sealTo(pair.publicKey, Buffer.from("secret"));
    const ct = Buffer.from(envelope.ct, "base64url");
    ct[0] = ct[0]! ^ 1;
    expect(() =>
      openSealed(pair.privateKey, { ...envelope, ct: ct.toString("base64url") }),
    ).toThrow();
    const other = sealTo(pair.publicKey, Buffer.from("secret"));
    expect(() => openSealed(pair.privateKey, { ...envelope, enc: other.enc })).toThrow();
    expect(() => openSealed(generateSealKeyPair().privateKey, envelope)).toThrow();
    expect(() =>
      openSealed(pair.privateKey, envelope, { info: Buffer.from("something else") }),
    ).toThrow();
    expect(() => openSealed(pair.privateKey, { ...envelope, ct: "AA" })).toThrow();
    expect(() => sealTo("not a key", Buffer.from("x"))).toThrow();
  });
});
