# kevu sync

how both versions keep an encrypted copy of a vault in the cloud. the server side is in `worker/`. sync is optional and off until the user turns it on. the vault file format in [`FORMAT.md`](FORMAT.md) does not change.

any change here affects both versions and the worker. shared fixtures are in `test-vectors/sync.json`.

## 1. sync phrase

- 16 random bytes, shown as 32 uppercase hex characters in 8 groups of 4 joined by `-`.
- readers MUST ignore whitespace, dashes and case.
- it is shown once. it MUST NOT be stored, logged, sent or put in a url.
- it opens the cloud files only. the master password is still needed to read what is inside, and the phrase cannot recover it.

## 2. keys

HKDF-SHA-256 over the 16 phrase bytes, salt `kevu-sync-v1` (ASCII), one `info` per value:

| value | info | bytes | use |
|---|---|---|---|
| vault id | `kevu-sync-v1/vaultId` | 16 | names the cloud vault. sent as lowercase hex. |
| access secret | `kevu-sync-v1/accessSecret` | 32 | proves access. sent as lowercase hex, never kept on the device. |
| wrap key | `kevu-sync-v1/wrapKey` | 32 | aes-256-gcm key for envelopes. never sent. |

## 3. envelope

one cloud file holds one folder. it is base64, wrapped at 76 columns, of:

| offset | size | field |
|---|---|---|
| 0 | 6 | magic, ASCII `KEVUS1` |
| 6 | 1 | version, `1` |
| 7 | 12 | random nonce, new for every write |
| 19 | n | aes-256-gcm output with its 16-byte tag |

- plaintext: UTF-8 JSON `{"name": folder name, "token": the vault file text, "deleted": true or false}`.
- associated data, 47 bytes: magic (6), version (1), vault id (16), file id (16), revision (8, big-endian).
- the file id is 16 random bytes, never derived from the folder name.

## 4. api

every call is `POST` with a JSON body, and answers JSON. an error is `{"error": text}`. calls below the line need `Authorization: Bearer <device token>`.

| path | body | answer |
|---|---|---|
| `/api/vault/create` | `vaultId`, `accessSecret` | |
| `/api/vault/join` | `vaultId`, `accessSecret` | `token` |
| **with a device token** | | |
| `/api/file/list` | | `files`: `id`, `revision`, `updatedAt` |
| `/api/file/download` | `fileId`, `revision` | `ciphertext`, `revision`, `deleted` |
| `/api/file/upload` | `fileId`, `baseRevision`, `ciphertext`, `deleted` | `revisions` |
| `/api/file/batch` | `files`: up to 100 uploads, all or nothing | `revisions` |
| `/api/device/list` | | `devices` |
| `/api/device/revoke` | `deviceId` | |
| `/api/vault/purge` | `vaultId`, `accessSecret` | |
| `/api/vault/delete` | `vaultId`, `accessSecret` | |

| status | meaning |
|---|---|
| 401 | wrong secret, or this device was removed. the client drops its session and keeps its files. |
| 403 | the calling website is not allowed, or another vault was named. |
| 409 | another device wrote first. sync again. |
| 413 | too large, or storage is full. |
| 429 | too many requests, uploads or new vaults. |

## 5. revisions and merging

- a new file starts at revision 1 (`baseRevision` 0). an upload is accepted only when `baseRevision` is the current revision.
- a client MUST ignore a revision lower than one it has already seen.
- deleting a folder uploads a new version marked deleted. history keeps the last 20 versions and everything younger than 30 days.
- each client keeps the last synced envelope of every file and merges three ways, item by item, by item id. a change on one side wins. changes on both sides keep both, one titled `(conflict copy)`. an edit beats a delete.
- a failed, empty or unreadable download MUST NOT change local files. local files are backed up before the first merge.
- the master password MUST have at least 12 characters to turn sync on.
