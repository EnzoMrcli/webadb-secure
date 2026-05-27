/**
 * ADB authentication: persistent RSA-2048 keypair, AUTH_SIGNATURE generation,
 * and conversion to Android's adbkey.pub binary format.
 *
 * Android adbkey.pub wire format:
 *
 *     base64(struct AdbRSAPublicKey)   space   user@host   NUL
 *
 *     struct AdbRSAPublicKey {
 *       uint32_t modulus_size_words;   // 64 for 2048-bit
 *       uint32_t n0inv;                // (-1 / n[0]) mod 2^32
 *       uint32_t n[modulus_size_words];     // modulus, LE-word array
 *       uint32_t rr[modulus_size_words];    // R^2 mod n, R = 2^(32 * words)
 *       uint32_t exponent;                  // typically 65537
 *     };
 */

import {
  bigIntToBytes,
  bytesToBigInt,
  byteLength,
  modInverse,
  modPow,
} from './bigint-rsa';
import { ADB_AUTH_TOKEN_SIZE } from './protocol';
import { AdbAuthError } from './errors';

const DB_NAME = 'webadb-secure';
const DB_VERSION = 1;
const STORE_NAME = 'keys';
const KEY_ID = 'default';

interface StoredKey {
  id: string;
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
  comment: string;
  createdAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
  });
}

function loadStoredKey(): Promise<StoredKey | null> {
  return openDb().then(
    (db) =>
      new Promise<StoredKey | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(KEY_ID);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve((req.result as StoredKey | undefined) ?? null);
      }),
  );
}

function saveStoredKey(key: StoredKey): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(key);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve();
      }),
  );
}

export interface AdbAuthKey {
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
  comment: string;
  androidPublicKey: Uint8Array<ArrayBuffer>;
}

export async function getOrCreateAuthKey(): Promise<AdbAuthKey> {
  let stored = await loadStoredKey();
  if (!stored) {
    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([0x01, 0x00, 0x01]),
        hash: 'SHA-1',
      },
      true,
      ['sign', 'verify'],
    );
    const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const host = typeof location !== 'undefined' && location.host ? location.host : 'browser';
    stored = {
      id: KEY_ID,
      publicJwk,
      privateJwk,
      comment: `webadb-secure@${host}`,
      createdAt: Date.now(),
    };
    await saveStoredKey(stored);
  }
  const androidPublicKey = encodeAndroidPublicKey(stored.publicJwk, stored.comment);
  return {
    publicJwk: stored.publicJwk,
    privateJwk: stored.privateJwk,
    comment: stored.comment,
    androidPublicKey,
  };
}

export async function deleteAuthKey(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).delete(KEY_ID);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve();
  });
}

/**
 * SHA-1 DigestInfo prefix (RFC 8017 §9.2).
 *
 *     30 21                              SEQUENCE (33 bytes)
 *       30 09                            SEQUENCE (9 bytes)
 *         06 05 2B 0E 03 02 1A           OID 1.3.14.3.2.26 (sha-1)
 *         05 00                          NULL
 *       04 14                            OCTET STRING (20 bytes follow)
 */
const SHA1_DIGEST_INFO = new Uint8Array([
  0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e,
  0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14,
]);

/**
 * Sign the 20-byte AUTH_TOKEN with PKCS#1 v1.5 padding.
 *
 *   EM = 0x00 || 0x01 || PS || 0x00 || DigestInfo(SHA-1) || token
 *
 * Then s = EM^d mod n, padded out to k bytes (256 for RSA-2048).
 */
export async function signAuthToken(
  token: Uint8Array<ArrayBuffer>,
  privateJwk: JsonWebKey,
): Promise<Uint8Array<ArrayBuffer>> {
  if (token.length !== ADB_AUTH_TOKEN_SIZE) {
    throw new AdbAuthError(
      `expected ${ADB_AUTH_TOKEN_SIZE}-byte AUTH token, got ${token.length}`,
    );
  }
  if (!privateJwk.n || !privateJwk.d) {
    throw new AdbAuthError('private JWK missing n or d');
  }

  const n = bytesToBigInt(base64UrlDecode(privateJwk.n));
  const d = bytesToBigInt(base64UrlDecode(privateJwk.d));
  const k = byteLength(n);

  const tLen = SHA1_DIGEST_INFO.length + token.length;
  if (tLen + 11 > k) {
    throw new AdbAuthError('RSA key too small for PKCS#1 v1.5 with SHA-1');
  }

  const em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x01;
  const psLen = k - tLen - 3;
  em.fill(0xff, 2, 2 + psLen);
  em[2 + psLen] = 0x00;
  em.set(SHA1_DIGEST_INFO, 2 + psLen + 1);
  em.set(token, 2 + psLen + 1 + SHA1_DIGEST_INFO.length);

  const m = bytesToBigInt(em);
  if (m >= n) {
    throw new AdbAuthError('encoded message exceeds modulus');
  }
  const s = modPow(m, d, n);
  return bigIntToBytes(s, k);
}

export function encodeAndroidPublicKey(
  jwk: JsonWebKey,
  comment: string,
): Uint8Array<ArrayBuffer> {
  if (!jwk.n || !jwk.e) {
    throw new AdbAuthError('public JWK missing n or e');
  }
  const n = bytesToBigInt(base64UrlDecode(jwk.n));
  const e = bytesToBigInt(base64UrlDecode(jwk.e));

  const modBytes = byteLength(n);
  if (modBytes !== 256) {
    throw new AdbAuthError(`expected 2048-bit modulus, got ${modBytes * 8}`);
  }
  const words = 64;

  // n0inv = -(n^-1) mod 2^32
  const r32 = 1n << 32n;
  const n0 = n & 0xffffffffn;
  const n0inv = (r32 - modInverse(n0, r32)) & 0xffffffffn;

  // rr = R^2 mod n, where R = 2^(32 * words) = 2^2048
  const R = 1n << BigInt(32 * words);
  const rr = (R * R) % n;

  const totalBytes = 4 + 4 + words * 4 + words * 4 + 4;
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);

  let offset = 0;
  view.setUint32(offset, words, true); offset += 4;
  view.setUint32(offset, Number(n0inv), true); offset += 4;

  let tmp = n;
  for (let i = 0; i < words; i++) {
    view.setUint32(offset, Number(tmp & 0xffffffffn), true);
    offset += 4;
    tmp >>= 32n;
  }

  tmp = rr;
  for (let i = 0; i < words; i++) {
    view.setUint32(offset, Number(tmp & 0xffffffffn), true);
    offset += 4;
    tmp >>= 32n;
  }

  view.setUint32(offset, Number(e), true);

  const struct = new Uint8Array(buf);
  const b64 = base64Encode(struct);
  const suffix = ` ${comment}\0`;
  const encoder = new TextEncoder();
  const b64Bytes = encoder.encode(b64);
  const suffixBytes = encoder.encode(suffix);
  const out = new Uint8Array(b64Bytes.length + suffixBytes.length);
  out.set(b64Bytes, 0);
  out.set(suffixBytes, b64Bytes.length);
  return out;
}

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  let b64 = input.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function base64Encode(bytes: Uint8Array<ArrayBuffer>): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}
