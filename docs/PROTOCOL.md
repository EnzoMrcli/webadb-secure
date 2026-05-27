# ADB protocol reference

The authoritative upstream is AOSP `packages/modules/adb/protocol.txt`.

## Wire format

Every message is a 24-byte little-endian header optionally followed by a payload of `data_length` bytes.

```
 byte  field         meaning
 ----  -----------   ------------------------------------------------
   0   command       little-endian 4-byte ASCII command id
   4   arg0          command-specific argument
   8   arg1          command-specific argument
  12   data_length   number of payload bytes that follow this header
  16   data_check    sum of payload bytes mod 2^32 (0 = "skipped")
  20   magic         command XOR 0xFFFFFFFF (framing check)
  24…  payload       data_length raw bytes
```

### Commands

| Name | Hex        | ASCII | arg0                | arg1            | payload                  |
| ---- | ---------- | ----- | ------------------- | --------------- | ------------------------ |
| CNXN | 0x4e584e43 | CNXN  | version             | max_payload     | identity string + `\0`   |
| AUTH | 0x48545541 | AUTH  | type (1/2/3)        | 0               | depends on type          |
| OPEN | 0x4e45504f | OPEN  | local_id (sender)   | 0               | destination + `\0`       |
| OKAY | 0x59414b4f | OKAY  | local_id (sender)   | remote_id       | empty                    |
| CLSE | 0x45534c43 | CLSE  | local_id (sender)   | remote_id       | empty                    |
| WRTE | 0x45545257 | WRTE  | local_id (sender)   | remote_id       | up to A_MAX_PAYLOAD      |

`arg0` is always "the sender's local id for this stream". `arg1` echoes "the recipient's id (from the sender's point of view)". When the device sends OKAY, `arg0` is the device-side id and `arg1` is the host's local id — which is how we route incoming packets back to the right stream by `arg1`.

### Version negotiation

`A_VERSION` = `0x01000001`. The lower nibble denotes "checksum is optional"; either side can send `data_check = 0`. We always compute checksums on send and accept either `0` or the correct value on receive.

`A_MAX_PAYLOAD` = `262144` (256 KiB).

## Handshake

```
host                                      device
  │                                          │
  ├── CNXN(A_VERSION, MAX, "host::feat") ──► │
  │                                          │
  │ ◄── AUTH(TOKEN, 0, 20-byte challenge) ───┤   (a)
  │                                          │
  ├── AUTH(SIGNATURE, 0, sig(challenge)) ──► │   (b)
  │                                          │
  │ ◄── AUTH(TOKEN, 0, chal2) ──────────┐    │   (c) signature didn't match
  │                                     │    │
  ├── AUTH(RSAPUBLICKEY, 0, pubkey) ────┘────► (d)
  │                                          │
  │   ◄── (device prompts user) ◄────────────┤
  │                                          │
  │ ◄── CNXN(version, MAX, banner) ──────────┤   (e)
```

### Signing the AUTH token

PKCS#1 v1.5 padding with the SHA-1 DigestInfo prefix, **no extra hashing**:

```
EM = 0x00 || 0x01 || PS || 0x00 || DigestInfo(SHA-1) || token
PS = (k - tLen - 3) bytes of 0xFF
tLen = 15 (DigestInfo) + 20 (token) = 35
k = 256 for RSA-2048
```

The signature is `s = EM^d mod n`. WebCrypto can't help — it always hashes input first. We extract the JWK private key and compute the modexp ourselves (`src/adb/bigint-rsa.ts`).

### Android adbkey.pub format

```c
struct AdbRSAPublicKey {
  uint32_t modulus_size_words;   // 64 for 2048-bit
  uint32_t n0inv;                // (-1 / n[0]) mod 2^32 (Montgomery)
  uint32_t n[modulus_size_words];     // modulus, little-endian words
  uint32_t rr[modulus_size_words];    // R^2 mod n, R = 2^(32*words)
  uint32_t exponent;
};
```

Then base64-encode and append `" user@host\0"`.

## Streams

A logical stream has two ids:
- `local_id` — chosen by us at OPEN; `arg0` when we send, `arg1` when the device sends.
- `remote_id` — chosen by the device on first OKAY; symmetric on the other side.

### Flow control

Strict "one WRTE in flight per direction per stream". Receivers must send OKAY for every received WRTE. Our `AdbStream.write()` honours this by tracking a promise resolved on every inbound OKAY (after the open one).

### Services we use

- `shell:<cmd>` — runs under `/system/bin/sh -c`. Merges stdout + stderr, no exit code.
- `shell,v2,raw:<cmd>` — frames stdout, stderr, and exit code:

  ```
  uint8  id        0=stdin 1=stdout 2=stderr 3=exit
  uint32 length    little-endian
  uint8  data[length]
  ```

  Only on devices whose CNXN banner advertises `shell_v2`.
