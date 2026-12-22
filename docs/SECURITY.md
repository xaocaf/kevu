# sync security

this covers optional sync. the vault file itself is described in [`FORMAT.md`](FORMAT.md), the protocol in [`SYNC.md`](SYNC.md).

nobody has audited this code independently.

## what is protected

- **a server that reads what it stores.** the phrase, master password, keys, items and folder names are never sent. the database holds ciphertext, and sha-256 hashes of the access secret and device tokens.
- **a stolen device token.** it can read and write ciphertext, but replacing the phrase, erasing history and deleting the vault also need the access secret. a removed device stops syncing.
- **a stolen sync phrase.** it opens the envelopes, not the vault files inside. those still need the master password.
- **swapped or old data.** each envelope is bound to its vault, file and revision. clients refuse older revisions, and the server refuses writes based on one.
- **lost history.** a deleted folder is a new version. the last 20 versions and everything younger than 30 days are kept.
- **failed syncs.** a failed or unreadable download never changes local files.
- **keys kept for syncing.** the phrase is never stored. the online version keeps the wrap key as a non-extractable browser key. the offline version keeps it in a file encrypted with the master password, outside the vault folder.

## what is not protected

- **the online version's own code.** the website delivers the code that encrypts. whoever controls the hosting account can change it. the content security policy lowers the risk of injected code, not this one. the offline version does not load code from the web.
- **a compromised device.** anything that can read an unlocked app can read the vault. the sync address and folder names are readable on the device itself.
- **a weak master password together with a stolen phrase.** the master password can then be guessed offline.
- **metadata.** cloudflare terminates https and sees addresses, times and sizes, and the access secret and device token in transit.
- **availability.** whoever controls the cloudflare account can delete the database. keep your local files.
- **abuse of an open api.** anyone who knows the address can create a vault. limits slow this down, but a determined attacker can use up the free allowance. sync then pauses and local vaults keep working.

protect the hosting and cloudflare accounts with two-factor sign-in.

## how the server is limited

- only websites in `ALLOWED_ORIGINS` may call it from a browser. this protects users from other sites. it does not keep out other programs.
- rate limits per client and vault are counted by each cloudflare location and are approximate. the daily and storage limits are exact.
- request logging is off. only the path and message of unexpected errors are logged.
