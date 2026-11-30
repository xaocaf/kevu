#!/usr/bin/env bash
# python -> typescript -> python: each side reads files the other side just wrote.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
py="$root/offline/env/bin/python"
[ -x "$py" ] || py="${PYTHON:-python3}"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT

echo "1/3 python writes vaults"
"$py" "$root/test-vectors/tools/cross.py" make "$dir"

echo "2/3 typescript reads them and writes its own"
(cd "$root/online" && KEVU_CROSS_DIR="$dir" npx vitest run tests/cross.test.ts)

echo "3/3 python reads the typescript vaults"
"$py" "$root/test-vectors/tools/cross.py" verify "$dir"

echo "cross-compatibility check passed"
