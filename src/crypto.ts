import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { ensure } from "./model.js";

const MAGIC = "harnessbaton-enc/1\n";
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;

type EnvelopeHeader = {
  format: "harnessbaton-enc/1";
  kdf: "scrypt";
  n: number;
  r: number;
  p: number;
  salt: string;
  cipher: "aes-256-gcm";
  iv: string;
  tag: string;
};

export function isEncryptedBundle(b: Buffer) {
  return (
    b.length > MAGIC.length &&
    b.subarray(0, MAGIC.length).toString("utf8") === MAGIC
  );
}

export function encryptBundle(plaintext: Buffer, passphrase: string): Buffer {
  ensure(
    typeof passphrase === "string" && passphrase.length >= 8,
    "Passphrase must be at least 8 characters",
  );
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const header: EnvelopeHeader = {
    format: "harnessbaton-enc/1",
    kdf: "scrypt",
    n: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    salt: salt.toString("base64"),
    cipher: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
  };
  return Buffer.concat([
    Buffer.from(MAGIC, "utf8"),
    Buffer.from(JSON.stringify(header) + "\n", "utf8"),
    encrypted,
  ]);
}

export function decryptBundle(bundle: Buffer, passphrase: string): Buffer {
  ensure(isEncryptedBundle(bundle), "Not an encrypted HarnessBaton bundle");
  ensure(
    typeof passphrase === "string" && passphrase.length > 0,
    "Passphrase required to decrypt bundle",
  );
  const rest = bundle.subarray(MAGIC.length);
  const nl = rest.indexOf(0x0a);
  ensure(nl > 0 && nl < 4096, "Corrupt encrypted bundle header");
  let header: EnvelopeHeader;
  try {
    header = JSON.parse(rest.subarray(0, nl).toString("utf8"));
  } catch {
    throw Error("Corrupt encrypted bundle header");
  }
  ensure(
    header.format === "harnessbaton-enc/1" &&
      header.kdf === "scrypt" &&
      header.cipher === "aes-256-gcm" &&
      header.n >= 16384 &&
      header.n <= 131072 &&
      header.r >= 1 &&
      header.r <= 16 &&
      header.p >= 1 &&
      header.p <= 4,
    "Unsupported encrypted bundle parameters",
  );
  const salt = Buffer.from(header.salt, "base64");
  const iv = Buffer.from(header.iv, "base64");
  const tag = Buffer.from(header.tag, "base64");
  ensure(
    salt.length === 16 && iv.length === 12 && tag.length === 16,
    "Invalid encrypted bundle metadata",
  );
  const key = scryptSync(passphrase, salt, KEY_LEN, {
    N: header.n,
    r: header.r,
    p: header.p,
    maxmem: 128 * 1024 * 1024,
  });
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([
      decipher.update(rest.subarray(nl + 1)),
      decipher.final(),
    ]);
  } catch {
    throw Error("Decryption failed: wrong passphrase or tampered bundle");
  }
}
