# webadb-secure

Auditable, from-scratch ADB-over-WebUSB client. **No third-party ADB libraries.**

Two devDeps only: `typescript` and `vite`. Everything ADB-related — protocol codec, USB transport, RSA-2048 authentication, stream multiplexing, shell — is written in this repository and lives under `src/adb/`.

## What it does

- Connects to an Android device over USB via WebUSB (no native bridge, no driver outside what the browser already provides).
- Performs the full ADB handshake (`CNXN` → `AUTH` dance → `CNXN`).
- Generates and persists an RSA-2048 signing key in IndexedDB on first run.
- Opens shell streams to run package-manager commands:
  - `pm list packages -f` and `-d`
  - `pm uninstall --user 0 <pkg>`
  - `pm disable-user --user 0 <pkg>`
  - `pm enable --user 0 <pkg>`
  - `cmd package install-existing --user 0 <pkg>`
- Validates every package name against a strict regex before splicing it into a shell command — there is no path from the UI to arbitrary command execution.

## Running locally

```pwsh
npm install
npm run dev
```

Open <http://127.0.0.1:5173> in Chrome, Edge, or any Chromium-based browser with WebUSB. **Firefox and Safari do not support WebUSB.**

On the Android device:

1. Enable Developer Options (tap *Build number* seven times in *Settings → About phone*).
2. Enable *USB debugging*.
3. Plug the device into the host computer.
4. Click "Connect device" — the browser pops up its WebUSB chooser. Pick the phone.
5. Accept the "Allow USB debugging from this computer?" prompt the first time.

## Important — Windows users

You do **NOT** need `adb.exe` installed. If you have it, it'll actively block this app because its daemon claims the USB interface exclusively. Run `adb kill-server` to release it.

Samsung / Xiaomi / Huawei OEM drivers also claim the ADB interface exclusively. Use [Zadig](https://zadig.akeo.ie/) to replace just the ADB interface's driver with **WinUSB** (reversible from Device Manager).

The app's activity log prints platform-specific troubleshooting steps if `claimInterface` fails.

## Layout

```
src/
  adb/
    protocol.ts      constants (command codes, USB class triple, etc.)
    packet.ts        24-byte header codec + payload checksum
    bigint-rsa.ts    modPow, modInverse, byte/BigInt helpers
    auth.ts          RSA key persistence + AUTH signature + adbkey.pub
    transport.ts     WebUSB framing (find interface, read/write packets)
    stream.ts        logical-stream state machine + flow control
    client.ts        connection lifecycle, handshake, packet dispatch
    shell.ts         shell: and shell,v2,raw: helpers
    errors.ts        typed error hierarchy
  pm/
    validation.ts    strict input validators
    packages.ts      pm/cmd package operations
  ui/
    app.ts           DOM controller
  main.ts            bootstrap
  styles.css

docs/
  ARCHITECTURE.md    layer diagram and module responsibilities
  PROTOCOL.md        packet format, handshake, auth flow, stream lifecycle
  SECURITY.md        threat model and mitigations
  TESTING.md         manual and automated test strategies
```

See `docs/ARCHITECTURE.md` for the full design and `docs/SECURITY.md` for the threat model.

## License

MIT. See [LICENSE](./LICENSE).
