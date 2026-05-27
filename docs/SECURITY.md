# Security model

## Trust assumptions

| Trusted | Untrusted |
| --- | --- |
| The local browser (origin isolation, secure context) | Other tabs / sites |
| The Android device once `device::` is in the banner | The device before AUTH completes |
| WebCrypto `generateKey` and IndexedDB origin scoping | Anything from the wire that we didn't ask for |
| Pinned `package-lock.json` versions | Untrusted USB hubs on the way to the device |

## Threat model

### T1 — Malicious UI input triggers arbitrary shell execution
Every command is built from a hard-coded template plus **validated tokens**:

- `validatePackageName` requires `^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$`.
- `validateUserId` requires an integer in `[0, 1_000_000]`.

Failing validation throws `AdbValidationError`; the command is never sent. New commands MUST validate any variable token.

### T2 — Corrupted USB frame is interpreted as a different command
Every header carries a `magic` field equal to `command XOR 0xFFFFFFFF`. The transport rejects frames whose magic doesn't match. Payload checksums are verified when non-zero. A desync results in immediate abort.

### T3 — Cross-origin code can read the persistent signing key
The key lives in IndexedDB scoped to the application's origin. The key is `extractable: true` because raw RSA signing requires reading `n` and `d` as BigInts (WebCrypto has no raw RSA mode).

**Mitigations users can apply**:
- Host on a dedicated subdomain.
- The bundled CSP forbids inline scripts, eval, and remote origins.
- Use the browser's "clear site data" to rotate the key.
- For higher assurance, wrap the JWK with a passphrase-derived AES-GCM key.

### T4 — Timing attacks on RSA signing
`bigint-rsa.ts` is NOT constant-time. `modPow` leaks the bit pattern of `d` through square-and-multiply timing. Acceptable for ADB — the attacker would need simultaneous microsecond-level timing on the host AND access to the USB cable. Do NOT reuse this module for TLS/JWT/etc.

### T5 — Malicious Android device sends crafted ADB packets
Until the handshake completes, anything from the device is treated as hostile:
- Bad `magic` → immediate abort.
- Bad `data_length` (> A_MAX_PAYLOAD) → immediate abort.
- Bad checksum → immediate abort.
- AUTH_SIGNATURE or AUTH_RSAPUBLICKEY from the device → ignored.
- Unsolicited CNXN mid-session → tear down.

After the handshake, device bytes are decoded as UTF-8 with `fatal: false` and rendered via `textContent`, never `innerHTML`.

### T6 — Browser dependency / supply chain
- 2 devDeps (`typescript`, `vite`) plus `@types/w3c-web-usb`.
- Bundled `index.html` ships a CSP with `default-src 'self'`.
- No service workers, no analytics, no fonts from CDNs.
- ~700 lines of TypeScript total under `src/adb` — small enough to read in one sitting.

### T7 — Stolen physical access to the host
If unlocked, IndexedDB is readable. Same trade-off as standard `adb` with `~/.android/adbkey`. Out of scope to defend in software.

## Defensive coding checklist

- [x] All shell-bound input goes through a whitelist validator
- [x] Packet headers validate magic before dispatch
- [x] Payload length bounded by `A_MAX_PAYLOAD` (256 KiB)
- [x] All device strings rendered with `textContent`, never `innerHTML`
- [x] CSP forbids inline scripts and external connections
- [x] No third-party ADB code in the dependency graph
- [x] Destructive actions require `confirm()`
- [x] Connection aborts on unexpected mid-session packets
- [x] IndexedDB writes are awaited before reporting key-creation success
- [x] Bulk reads enforce no-surplus invariant (out-of-sync → abort)

## What this does not do

- Does not verify the device identity beyond "USB descriptor matches FF/42/01".
- Does not encrypt the IndexedDB-stored signing key at rest.
- Does not implement ADB-over-TLS (`STLS`). On USB this is the same cleartext as official `adb`.
