-- D1 schema for the cloud vault. Times are unix milliseconds.
-- Few indexes on purpose: every index adds a billed row to each write.

CREATE TABLE Vault (
  id         TEXT PRIMARY KEY NOT NULL,
  accessHash TEXT NOT NULL,
  createdAt  INTEGER NOT NULL,
  -- Running totals, so a limit check reads one row instead of the whole history.
  bytes      INTEGER NOT NULL DEFAULT 0,
  uploadDay  INTEGER NOT NULL DEFAULT 0,
  uploads    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX Vault_createdAt ON Vault (createdAt);

CREATE TABLE Device (
  id         TEXT PRIMARY KEY NOT NULL,
  vaultId    TEXT NOT NULL REFERENCES Vault (id) ON DELETE CASCADE,
  tokenHash  TEXT NOT NULL UNIQUE,
  createdAt  INTEGER NOT NULL,
  lastSeenAt INTEGER NOT NULL,
  revoked    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX Device_vaultId ON Device (vaultId);

CREATE TABLE SyncFile (
  id        TEXT PRIMARY KEY NOT NULL,
  vaultId   TEXT NOT NULL REFERENCES Vault (id) ON DELETE CASCADE,
  revision  INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);
CREATE INDEX SyncFile_vaultId ON SyncFile (vaultId);

CREATE TABLE SyncVersion (
  fileId     TEXT NOT NULL REFERENCES SyncFile (id) ON DELETE CASCADE,
  revision   INTEGER NOT NULL,
  createdAt  INTEGER NOT NULL,
  deleted    INTEGER NOT NULL,
  size       INTEGER NOT NULL,
  ciphertext TEXT NOT NULL,
  PRIMARY KEY (fileId, revision)
);
