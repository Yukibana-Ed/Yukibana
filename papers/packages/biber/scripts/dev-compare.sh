#!/bin/bash
# dev-compare.sh [case-regex]: build biber-rs, then compare it with biber 2.24
# on the dev cases (biber's own tests) and on the generated documents.
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
cargo build --release --manifest-path "$here/Cargo.toml" >&2 || exit 2
cmd="$here/target/release/biber-rs"
re=${1:-.}
echo "== tests"; /home/user/biber-dev/compare.sh "$cmd" "$re" < /dev/null | tail -n "${TAIL:-200}"
echo "== gen";   SET=gen /home/user/biber-dev/compare.sh "$cmd" "$re" < /dev/null | tail -n "${TAIL:-200}"
