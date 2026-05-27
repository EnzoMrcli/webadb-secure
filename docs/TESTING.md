# Testing and debugging

## Browser compatibility

| Browser            | WebUSB | Notes                                                                  |
| ------------------ | ------ | ---------------------------------------------------------------------- |
| Chrome ≥ 61        | ✅     | Primary target. `chrome://device-log` for USB-level debugging.        |
| Edge ≥ 79          | ✅     | Chromium-based.                                                        |
| Opera ≥ 48         | ✅     | Chromium-based.                                                        |
| Chrome OS          | ✅     | Permissions UI behaves like desktop Chrome.                            |
| Chrome on Android  | ⚠️     | Limited; works for some devices but not for sibling phones.            |
| Firefox            | ❌     | Mozilla explicitly opposes WebUSB.                                     |
| Safari             | ❌     | WebKit hasn't shipped WebUSB.                                          |

WebUSB requires a **secure context**: HTTPS or `http://localhost` / `http://127.0.0.1`. Vite's dev server uses 127.0.0.1 by default.

## Manual smoke test

1. `npm install && npm run dev`
2. Open `http://127.0.0.1:5173` in Chrome.
3. Plug in a phone with USB debugging enabled.
4. Click **Connect device** and select the phone.
5. Accept the "Allow USB debugging?" prompt.
6. Verify:
   - Log shows `Connected: device serial=… features=[shell_v2,…]`.
   - Connection badge turns green.
   - Package list populates (200+ entries typically).
7. Pick a non-critical app and click **Disable**. Confirm. The row flips to strike-through.
8. Click **Enable** on the same row; it flips back.
9. Pick a system app, click **Uninstall (user 0)**, confirm. The row disappears.
10. Toggle "show system packages", find the uninstalled app, click **Reinstall**.

## Debugging ADB packets

Add a single log line in `transport.ts` to dump every packet:

```ts
console.debug('[adb tx]', commandName(packet.command), packet.arg0, packet.arg1, packet.payload.length);
```

For byte-level inspection:

```ts
console.debug('[adb tx bytes]', new Uint8Array(encodeHeader(packet)));
```

Compare against `adb -d shell` traffic via Wireshark on `usbmon` (Linux) or `chrome://device-log` (Chrome).

## Cross-checking auth

Verify the signing path round-trips:

```ts
const n = bytesToBigInt(base64UrlDecode(publicJwk.n!));
const e = bytesToBigInt(base64UrlDecode(publicJwk.e!));
const sig = await signAuthToken(token, privateJwk);
const recovered = modPow(bytesToBigInt(sig), e, n);
console.assert(recovered === expected, 'signature does not round-trip');
```

## Unit tests (suggested)

Add `vitest` if you want CI. Easy first targets:

- `packet.ts`: encode/decode round-trip, magic validation, checksum
- `bigint-rsa.ts`: modPow against test vectors, modInverse(7, 26) === 15
- `auth.ts`: encodeAndroidPublicKey round-trip, signAuthToken output length
- `pm/validation.ts`: acceptance and rejection cases

## Known device quirks

- Some Pixel devices send a CNXN with the trailing NUL stripped. `parseBanner` strips trailing NULs defensively.
- Some MTK devices send WRTE before a second OKAY; `AdbStream.handlePacket` treats the first WRTE on an un-opened stream as implicit open completion.
- Older devices (< Android 4.2.2) don't implement AUTH and send CNXN directly.
- `pm enable` may fail for fully-uninstalled apps; use `cmd package install-existing` instead.

## When something fails

| Symptom | Likely cause |
| --- | --- |
| `requestDevice` shows no devices | Phone not in USB-debug mode, or Type-C port is charge-only |
| Connect hangs forever | User hasn't accepted the on-phone prompt yet |
| `bad magic` in console | Bulk read got out of sync. Disconnect and reconnect. |
| `transferOut status=stall` | Endpoint stalled; close and reopen |
| `Package … not found` | Wrong package name or app not installed for user 0 |
| Reinstall fails with `Unknown package` | App fully uninstalled, no `/system` copy left |
| `Unable to claim interface` on Windows | adb daemon running OR OEM exclusive driver — see README "Windows users" |
