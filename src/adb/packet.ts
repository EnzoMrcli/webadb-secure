/**
 * ADB packet codec — pure functions over byte buffers, no I/O.
 *
 * On the wire, every ADB message starts with a 24-byte little-endian header
 * followed by `data_length` bytes of payload:
 *
 *   offset  size  field         meaning
 *   ------  ----  ------------  -------------------------------------------
 *     0     4     command       little-endian 4-byte ASCII command id
 *     4     4     arg0          command-specific argument
 *     8     4     arg1          command-specific argument
 *    12     4     data_length   number of payload bytes that follow
 *    16     4     data_check    sum of payload bytes mod 2^32 (or 0 in V1+)
 *    20     4     magic         command XOR 0xFFFFFFFF (frame validation)
 *    24     N     payload       `data_length` raw bytes
 *
 * `data_check` may be sent as 0 by V1+ peers; on the receive side we accept
 * either the literal correct sum or 0 to remain compatible.
 *
 * `magic` is a cheap framing check: if a packet is corrupted or we lose sync
 * with the stream, the magic mismatch makes us fail loudly instead of
 * silently interpreting garbage as a command.
 */

import {
  A_MAGIC_MASK,
  ADB_HEADER_SIZE,
  AdbCommand,
  AdbCommandValue,
} from './protocol';
import { AdbProtocolError } from './errors';

export interface AdbPacket {
  command: AdbCommandValue | number;
  arg0: number;
  arg1: number;
  /**
   * Explicit `Uint8Array<ArrayBuffer>` (not the looser `Uint8Array` alias)
   * because WebUSB's `transferOut` requires the strict, non-shared variant
   * since TypeScript 5.7's typed-array generics landed. Producing payloads
   * via `new Uint8Array(N)` or `TextEncoder.encode` naturally yields this
   * type, so no casts are needed at call sites.
   */
  payload: Uint8Array<ArrayBuffer>;
}

/**
 * Sum bytes mod 2^32 — the ADB payload checksum.
 */
export function checksum(data: Uint8Array<ArrayBuffer>): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    sum = (sum + data[i]) >>> 0;
  }
  return sum;
}

/**
 * Encode a packet header as a 24-byte ArrayBuffer.
 */
export function encodeHeader(packet: AdbPacket): ArrayBuffer {
  const buf = new ArrayBuffer(ADB_HEADER_SIZE);
  const view = new DataView(buf);
  view.setUint32(0, packet.command >>> 0, true);
  view.setUint32(4, packet.arg0 >>> 0, true);
  view.setUint32(8, packet.arg1 >>> 0, true);
  view.setUint32(12, packet.payload.length, true);
  view.setUint32(16, checksum(packet.payload), true);
  view.setUint32(20, (packet.command ^ A_MAGIC_MASK) >>> 0, true);
  return buf;
}

export interface AdbHeader {
  command: number;
  arg0: number;
  arg1: number;
  dataLength: number;
  dataCheck: number;
}

/**
 * Decode a 24-byte header, validating the magic word.
 */
export function decodeHeader(buffer: ArrayBufferLike, byteOffset = 0): AdbHeader {
  if (buffer.byteLength - byteOffset < ADB_HEADER_SIZE) {
    throw new AdbProtocolError(
      `short header: have ${buffer.byteLength - byteOffset} bytes, need ${ADB_HEADER_SIZE}`,
    );
  }
  const view = new DataView(buffer, byteOffset, ADB_HEADER_SIZE);
  const command = view.getUint32(0, true);
  const arg0 = view.getUint32(4, true);
  const arg1 = view.getUint32(8, true);
  const dataLength = view.getUint32(12, true);
  const dataCheck = view.getUint32(16, true);
  const magic = view.getUint32(20, true);

  if (((command ^ magic) >>> 0) !== A_MAGIC_MASK) {
    throw new AdbProtocolError(
      `bad magic: command=0x${command.toString(16)} magic=0x${magic.toString(16)}`,
    );
  }
  return { command, arg0, arg1, dataLength, dataCheck };
}

/**
 * Validate that a payload matches the checksum from the header.
 * Sending peers MAY use 0 to skip — we accept 0 as "not checked".
 */
export function verifyPayloadChecksum(
  expected: number,
  payload: Uint8Array<ArrayBuffer>,
): void {
  if (expected === 0) return;
  const actual = checksum(payload);
  if (actual !== expected) {
    throw new AdbProtocolError(
      `payload checksum mismatch: header=0x${expected.toString(16)} computed=0x${actual.toString(16)}`,
    );
  }
}

/** Build a complete packet as a single Uint8Array (used by tests). */
export function encodePacket(packet: AdbPacket): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(encodeHeader(packet));
  const out = new Uint8Array(header.length + packet.payload.length);
  out.set(header, 0);
  out.set(packet.payload, header.length);
  return out;
}

/** Empty payload constant — avoid allocating a fresh zero-length array each send. */
export const EMPTY_PAYLOAD: Uint8Array<ArrayBuffer> = new Uint8Array(0);

/** Build a packet object with EMPTY_PAYLOAD if no payload is supplied. */
export function pkt(
  command: AdbCommandValue,
  arg0: number,
  arg1: number,
  payload: Uint8Array<ArrayBuffer> = EMPTY_PAYLOAD,
): AdbPacket {
  return { command, arg0, arg1, payload };
}

export { AdbCommand };
