/**
 * ADB wire protocol constants.
 *
 * References (read these alongside the code):
 *   - AOSP packages/modules/adb/protocol.txt
 *   - AOSP packages/modules/adb/adb.h
 *
 * All multi-byte fields on the wire are little-endian uint32. Command codes
 * are little-endian readings of 4-character ASCII identifiers, e.g.
 *   "CNXN" == 0x4e584e43.
 */

export const A_MAGIC_MASK = 0xffffffff;

/**
 * Protocol version we advertise.
 *  - 0x01000000  baseline V1
 *  - 0x01000001  V1 + checksum is optional (sender may zero it)
 * Devices negotiate the lower of the two ends. We always compute checksums
 * so we are compatible with both.
 */
export const A_VERSION = 0x01000001;
export const A_VERSION_MIN = 0x01000000;

/** Maximum payload we accept per packet (256 KiB). */
export const A_MAX_PAYLOAD = 0x40000;

/**
 * Command identifiers (little-endian 4-byte ASCII).
 */
export const AdbCommand = {
  SYNC: 0x434e5953, // "SYNC"
  CNXN: 0x4e584e43, // "CNXN"
  AUTH: 0x48545541, // "AUTH"
  OPEN: 0x4e45504f, // "OPEN"
  OKAY: 0x59414b4f, // "OKAY"
  CLSE: 0x45534c43, // "CLSE"
  WRTE: 0x45545257, // "WRTE"
  STLS: 0x534c5453, // "STLS" - modern STARTTLS handshake, not implemented
} as const;
export type AdbCommandValue = (typeof AdbCommand)[keyof typeof AdbCommand];

/** arg0 values for AUTH packets. */
export const AdbAuthType = {
  TOKEN: 1,
  SIGNATURE: 2,
  RSAPUBLICKEY: 3,
} as const;
export type AdbAuthTypeValue = (typeof AdbAuthType)[keyof typeof AdbAuthType];

/** USB descriptor triple that identifies an Android ADB interface. */
export const ADB_USB_CLASS = 0xff;
export const ADB_USB_SUBCLASS = 0x42;
export const ADB_USB_PROTOCOL = 0x01;

/** Length of the AUTH challenge token sent by the device. */
export const ADB_AUTH_TOKEN_SIZE = 20;

/** ADB header is always exactly 24 bytes (6 uint32s). */
export const ADB_HEADER_SIZE = 24;

/** Human-readable name for logging. Unknown commands render as hex. */
export function commandName(command: number): string {
  for (const [name, value] of Object.entries(AdbCommand)) {
    if (value === command) return name;
  }
  return `0x${command.toString(16).padStart(8, '0')}`;
}
