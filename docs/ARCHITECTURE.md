# Architecture

```
┌────────────────────────────────────────────────────────────────┐
│                            UI                                  │
│  src/ui/app.ts  ─ DOM, filter, action buttons, activity log    │
└────────────────┬───────────────────────────────────────────────┘
                 │ calls
                 ▼
┌────────────────────────────────────────────────────────────────┐
│                      Package manager                           │
│  src/pm/packages.ts  ─ list / uninstall / disable / enable     │
│  src/pm/validation.ts ─ strict input validators                │
└────────────────┬───────────────────────────────────────────────┘
                 │ runShellV2Command(command)
                 ▼
┌────────────────────────────────────────────────────────────────┐
│                       Shell helpers                            │
│  src/adb/shell.ts                                              │
│   • runShellCommand    (legacy shell: service)                 │
│   • runShellV2Command  (shell,v2,raw: with framed I/O + exit)  │
└────────────────┬───────────────────────────────────────────────┘
                 │ connection.open("shell:…")
                 ▼
┌────────────────────────────────────────────────────────────────┐
│                  Connection + streams                          │
│  src/adb/client.ts     ─ handshake, dispatch, lifecycle        │
│  src/adb/stream.ts     ─ per-stream FSM + flow control         │
└────────────────┬───────────────────────────────────────────────┘
                 │ writePacket / readPacket
                 ▼
┌────────────────────────────────────────────────────────────────┐
│                    Authentication                              │
│  src/adb/auth.ts       ─ RSA key persistence, sign, pubkey blob│
│  src/adb/bigint-rsa.ts ─ modPow / modInverse helpers           │
└────────────────┬───────────────────────────────────────────────┘
                 │ used during handshake
                 ▼
┌────────────────────────────────────────────────────────────────┐
│                     USB transport                              │
│  src/adb/transport.ts  ─ find interface, claim, bulk I/O       │
│  src/adb/packet.ts     ─ 24-byte header codec + checksum       │
│  src/adb/protocol.ts   ─ constants (command codes, sizes)      │
└────────────────┬───────────────────────────────────────────────┘
                 │ navigator.usb.*
                 ▼
            WebUSB → device
```

## Module responsibilities

### `src/adb/protocol.ts`
Constants only. Command codes (`CNXN`, `AUTH`, …), protocol version, max payload, USB class triple, AUTH subtypes, header size. No code that touches the device.

### `src/adb/packet.ts`
Pure functions: encode a 24-byte header from an `AdbPacket`, decode one back, verify the magic word, compute and verify payload checksums. No I/O, trivially testable.

### `src/adb/bigint-rsa.ts`
`modPow`, `modInverse`, `byteLength`, `bytesToBigInt`, `bigIntToBytes`. Used only by `auth.ts`. **NOT constant-time**; suitable only for the local ADB signing use case.

### `src/adb/auth.ts`
- Opens an IndexedDB store, persists a 2048-bit RSA key on first run.
- Signs the 20-byte `AUTH_TOKEN` challenge using PKCS#1 v1.5 padding with the SHA-1 DigestInfo prefix. Hashing is **not** re-applied.
- Exports the public key into Android's adbkey.pub byte layout for the `AUTH_RSAPUBLICKEY` packet.

### `src/adb/transport.ts`
- `findAdbInterface(device)` walks USB configurations to locate the class=0xFF / subclass=0x42 / protocol=0x01 interface and its bulk IN/OUT endpoints.
- `AdbUsbTransport.open()` / `close()` claim and release the interface.
- `writePacket()` serializes calls through a promise chain.
- `readPacket()` reads exactly 24 bytes, validates magic, then reads `data_length` bytes and validates the checksum.

### `src/adb/stream.ts`
A single multiplexed ADB stream with flow control (one WRTE in flight per direction).

### `src/adb/client.ts`
Drives the handshake inline (CNXN → AUTH loop → CNXN), starts a read loop once connected, dispatches OKAY/WRTE/CLSE to streams by `arg1` (== our local id).

### `src/adb/shell.ts`
- `runShellCommand`: opens `shell:<cmd>`, drains until CLSE, returns one UTF-8 string.
- `runShellV2Command`: opens `shell,v2,raw:<cmd>` if the device banner advertises `shell_v2`. Parses the framed protocol into stdout / stderr / exit code.

### `src/pm/validation.ts`
Strict regex-based validators. Throws `AdbValidationError` on rejection.

### `src/pm/packages.ts`
The five package-manager operations the brief asks for, plus `listPackages` / `listDisabledPackages`. Every variable input passes through a validator before being concatenated into the command string.

### `src/ui/app.ts`
Vanilla DOM controller. Wires buttons to actions, renders the table, filters by substring, gates destructive actions behind `confirm()`.

## Plan for building this from scratch

1. `protocol.ts` — constants.
2. `packet.ts` — header codec and checksum.
3. `bigint-rsa.ts` — BigInt helpers, verify against known test vectors.
4. `auth.ts` — RSA key generation + signing.
5. `transport.ts` — WebUSB framing.
6. `stream.ts` + `client.ts` — connection logic.
7. `shell.ts`.
8. `pm/*` — validators first, then commands.
9. UI last — by this point the API is stable.

Pinning the order matters: each layer is testable in isolation against the layer below.
