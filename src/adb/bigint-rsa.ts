/**
 * Raw RSA primitives built on native BigInt.
 *
 * Why do we need this at all?
 *   - WebCrypto's RSASSA-PKCS1-v1_5 always hashes its input internally.
 *   - The ADB AUTH protocol asks us to sign a 20-byte challenge that IS
 *     ALREADY a SHA-1-sized blob — i.e. we want PKCS#1 v1.5 padding around
 *     the token as if it were a SHA-1 digest, with no extra hashing.
 *   - There is no "raw RSA" mode in WebCrypto. So we extract the JWK, parse
 *     n and d as BigInts, build the padded message manually, and compute
 *     `s = m^d mod n` ourselves.
 *
 * Trade-off:
 *   - BigInt is variable-time. This implementation leaks timing through
 *     `modPow`. It is appropriate for ADB authentication — the "secret"
 *     here is a per-user signing key used over a physically connected USB
 *     cable, not a server-side key under network attack. Do NOT reuse this
 *     module for cookie signing, TLS, JWT, or anything network-facing.
 */

import { AdbProtocolError } from './errors';

/** Decode a big-endian byte string into a non-negative BigInt. */
export function bytesToBigInt(bytes: Uint8Array<ArrayBuffer>): bigint {
  let result = 0n;
  for (let i = 0; i < bytes.length; i++) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

/** Encode a BigInt as a fixed-length big-endian byte string. */
export function bigIntToBytes(value: bigint, length: number): Uint8Array<ArrayBuffer> {
  if (value < 0n) {
    throw new AdbProtocolError('bigIntToBytes: value must be non-negative');
  }
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) {
    throw new AdbProtocolError(
      `bigIntToBytes: value overflows ${length} bytes`,
    );
  }
  return out;
}

/** Number of bytes needed to represent `n` in unsigned big-endian. */
export function byteLength(n: bigint): number {
  if (n === 0n) return 0;
  let bits = 0;
  let x = n;
  while (x > 0n) {
    bits++;
    x >>= 1n;
  }
  return (bits + 7) >> 3;
}

/** Modular exponentiation: (base^exp) mod modulus. NOT constant-time. */
export function modPow(base: bigint, exp: bigint, modulus: bigint): bigint {
  if (modulus <= 0n) {
    throw new AdbProtocolError('modPow: modulus must be positive');
  }
  if (modulus === 1n) return 0n;
  let result = 1n;
  let b = base % modulus;
  if (b < 0n) b += modulus;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) {
      result = (result * b) % modulus;
    }
    e >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

/** Modular inverse via extended Euclidean. Throws when gcd(a, m) != 1. */
export function modInverse(a: bigint, m: bigint): bigint {
  let oldR = a;
  let r = m;
  let oldS = 1n;
  let s = 0n;
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  if (oldR !== 1n && oldR !== -1n) {
    throw new AdbProtocolError('modInverse: not invertible');
  }
  return ((oldS % m) + m) % m;
}
