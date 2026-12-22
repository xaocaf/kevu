# kevu file format

this describes the encrypted vault file that both kevu versions read and write. it was written from the offline implementation (`offline/core/crypto.py`, `offline/core/store.py`) and the online implementation (`online/src/crypto/vault.ts`, `online/src/core/store.ts`) must match it. the words MUST, MUST NOT and MAY are used in the usual sense.

any change to this document is a format change. see `CONTRIBUTING.md`.

## 1. overview

- one **folder** of the vault is one file. a vault is a set of such files that share one master password.
- a file is encrypted with **AES-256-GCM**. the key comes from the master password with **Argon2id**.
- the whole plaintext, including item titles, is inside the ciphertext. nothing about the contents is visible in the file.

## 2. file container

the file is text. it is the **base64** (standard alphabet `A-Z a-z 0-9 + /`, with `=` padding) of a binary blob.

- writers MUST wrap the base64 at 76 columns with `\n` line breaks and MUST NOT add a trailing newline.
- readers MUST ignore all ASCII whitespace (space, tab, `\r`, `\n`) anywhere in the text, and MUST then require valid base64 with correct padding. a file with line breaks of any style, a trailing newline, or no line breaks at all is valid.

## 3. binary blob

all integers are **big-endian**.

| offset | size | field | value |
|---|---|---|---|
| 0 | 6 | magic | ASCII `KEVUV1`. the legacy value `LUVLT1` MUST also be accepted when reading. |
| 6 | 1 | version | `1` |
| 7 | 1 | algorithm | `1` = Argon2id + AES-256-GCM |
| 8 | 4 | time cost `t` | Argon2 passes |
| 12 | 4 | memory cost `m` | Argon2 memory in KiB |
| 16 | 1 | parallelism `p` | Argon2 lanes |
| 17 | 16 | salt | random |
| 33 | 12 | nonce | random |
| 45 | n | ciphertext | AES-GCM output, ends with the 16-byte tag |

bytes 0 to 44 are the **header** (45 bytes). the blob MUST be at least 45 + 16 = 61 bytes long.

because the file starts with the magic, the first 8 base64 characters identify a kevu file: `S0VWVVYx` for `KEVUV1` and `TFVWTFQx` for `LUVLT1`. implementations use this prefix to find vault files without relying on a file name or extension.

## 4. key derivation

- function: Argon2id, version 0x13 (19).
- password: the master password as **UTF-8 bytes**, exactly as typed. no Unicode normalization, trimming or case folding is applied.
- salt: bytes 17 to 32 of the blob.
- parameters: `t`, `m`, `p` from the header. no secret and no associated data.
- output: 32 bytes.

defaults written by both versions: `t = 4`, `m = 262144` (256 MiB), `p = 4`.

### reader limits

a reader MUST refuse a file, before deriving a key, when:

- magic is not `KEVUV1` or `LUVLT1`, or version is not 1, or algorithm is not 1
- `t` is not in 1 to 64
- `m` is not in 8 to 4194304 (KiB)
- `p` is not in 1 to 64

the limits stop a crafted file from forcing an unbounded amount of work. an implementation MAY apply a lower memory limit that fits its platform and MUST then report the file as unreadable with a clear reason, not as a wrong password. the online version refuses `m` above 1048576 KiB (1 GiB).

## 5. encryption

- cipher: AES-256-GCM, 12-byte nonce, 16-byte tag appended to the ciphertext.
- **associated data (AAD): the full 45-byte header**, including salt and nonce.
- plaintext: UTF-8 text (section 6).

a writer MUST use a fresh random salt and a fresh random nonce for every save, and SHOULD decrypt the result again and compare it with the input before replacing any file. files SHOULD be replaced atomically so a crash cannot leave a half-written vault.

on decryption, an authentication failure means a wrong password or a modified file. implementations cannot tell these apart and MUST report both the same way. the decrypted bytes MUST be valid UTF-8, and a leading byte order mark MUST be kept as part of the text.

## 6. plaintext

the plaintext is a JSON document:

```json
{"kevu":1,"logins":[ ...items... ]}
```

the top-level `kevu` value MUST be the number `1`. writers MAY use any JSON whitespace and MUST NOT escape non-ASCII characters unnecessarily.

### items

| field | type | rule |
|---|---|---|
| `title` | string | required. trimmed. empty after trimming is an error. |
| `username` | string | default `""` |
| `password` | string | default `""` |
| `website` | string | default `""` |
| `note` | string | default `""` |
| `category` | string | one of `email social finance wallets dev wifi other`, otherwise `""` (automatic) |
| `favorite` | boolean | default `false` |
| `order` | object | keys `fav` and `cat` only, integer values. other keys are dropped. |
| `deleted` | integer | unix time in seconds when moved to trash. `0` or absent means not deleted. |
| `id` | string | 16 lowercase hex characters. a missing or malformed id is replaced with a new random one. |
| `updated` | integer | unix time in seconds. a missing or non-positive value becomes the current time. |

- `null` string fields count as `""`.
- each of the five text fields is limited to 100000 characters (Unicode code points).
- unknown fields are dropped when an item is read and saved again.
- items are kept in the order they appear in the list. that order is the manual order inside a folder.

### legacy plaintext

if the decrypted text is not a JSON object with `kevu` equal to `1`, it is treated as a single note: the text, or the text decoded from base64 when it is valid base64 of at least 8 characters that decodes to UTF-8 where more than 95% of the characters are printable. the vault then holds one item titled `Saved notes` with that text as `note`. if the text is empty, the folder is empty. the next save writes the normal format and keeps a backup of the old file.

## 7. master password rules

- the minimum length is **8 Unicode code points**, checked only when a master password is created or changed. files are never rejected for the length of the password that opened them.
- the same master password opens every file of a vault. a file that does not open with it is shown as having its own password and can be converted by entering that password.

## 8. what is not part of the format

- folder names are the file names. names follow `^[\w][\w .'()&-]{0,63}$` (Unicode word characters) when created in the app.
- the order of folders, the trash, backups and app settings are stored by each version in its own way. the offline version keeps `.trash/`, `.backups/` and `.kevu-order.json` next to the files and settings in `~/.config/kevu/settings.json`. the online version keeps equivalents in the browser.
- moving a vault between versions means moving the encrypted files: copy them into the offline vault folder, or use **import** online, and use **export** online to get them back out. with sync on, both versions keep the same vault without moving files (`SYNC.md`).

## 9. known ambiguities and weaknesses

these are not changed here. they are listed so nobody is surprised.

1. **no password normalization.** the same visible password typed with a different keyboard or input method can be a different byte sequence and a different key. both versions behave the same today, so changing this would break existing vaults.
2. **password length counts.** the minimum is counted in code points in both versions. a platform that counts UTF-16 units or bytes would disagree for emoji and accented characters.
3. **attacker-chosen work.** the header sets the Argon2 cost within the limits above, so a crafted file can make a reader spend up to 4 GiB and 64 passes. tighter limits would stop this and could be added in a later version.
4. **length leaks.** there is no padding, so the file size reveals roughly how much is stored.
5. **unknown fields are lost** when an item is saved, so a newer writer's extra fields do not survive a round trip through an older version.
6. **`kevu` equals `1`.** the offline code uses Python equality, which also accepts `1.0` and `true`. the online code accepts only the number `1`. writers always write `1`.
7. **non-string field values.** a number or boolean where a string is expected is turned into text with the platform's own rules (`True` against `true`, `1.0` against `1`). writers always write strings.
8. **"printable" in legacy plaintext** follows each platform's Unicode tables, so the 95% test can differ at the margin for unusual characters.
9. **lone surrogates** in text cannot be encoded as UTF-8 by the offline version, so such an item cannot be saved there.
10. **memory.** a valid file can ask for more memory than a browser can give. see section 4.

## 10. test vectors

`test-vectors/` holds files made with throwaway passwords, with the exact plaintext each must decrypt to, plus files that every implementation must refuse. both versions run them in their test suites, and `online/scripts/cross-test.sh` makes each version decrypt files the other one just wrote.
