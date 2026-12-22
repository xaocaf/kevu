# contributing

one repository, two apps (`offline/` and `online/`) that share one file format, and the sync api they both use (`worker/`).

## branches

- `main` is stable and releasable. nothing is developed directly on it except repo-wide changes (docs, readmes, shared folders).
- `dev/offline` is where the offline app is developed.
- `dev/online` is where the online app is developed.

work on the branch of the version you are changing. when it is ready, merge it into `main`. keep the dev branches up to date by merging `main` back into them.

```bash
git switch dev/online
git merge main
```

## commits

start every commit message with a prefix that says what it touches:

| prefix | use for |
|---|---|
| `offline:` | changes under `offline/` |
| `online:` | changes under `online/` |
| `worker:` | changes under `worker/` |
| `format:` | the encrypted file format or the sync protocol (see below) |
| `docs:` | documentation only |
| `repo:` | repo-wide setup such as layout, ignore files, tooling |

keep commits small and focused. one logical change per commit.

## check before you push

install each part first, as its readme says. everything runs on fake data in temporary folders.

```bash
(cd offline && env/bin/python -m unittest discover -s tests -t .)
(cd online && npm run build && npm test && npm run test:cross)
(cd worker && npm run typecheck && npm test)
```

## releases

tag releases on `main` once a version is merged, one tag per version:

```bash
git tag offline-v1.0.0
git tag online-v1.0.0
```

## changing the file format

the format is shared, so a change to it affects both versions. never change it in only one place.

1. update `docs/FORMAT.md` first.
2. update the fixtures in `test-vectors/`.
3. make the matching change in both versions.
4. use the `format:` prefix and say clearly in the message that the format changed and whether older files still open.

a format change merges into `main` only when both versions pass the shared test vectors.

the same goes for sync: `docs/SYNC.md` and `test-vectors/sync.json` first, then `worker/` and both versions.

## never commit real vaults

`saved_files/`, `*.kevu`, saved sync phrases, local databases, `.env*`, build output and virtual environments are git-ignored. an exported folder has no file extension, so git cannot recognize it: save exports outside the repository. this lists staged or committed vault files and should print nothing:

```bash
git grep --cached -lE '^(S0VWVVYx|TFVWTFQx)' -- ':!test-vectors'
```

test data must be generated with throwaway passwords. vault files for tests live in `test-vectors/`.
