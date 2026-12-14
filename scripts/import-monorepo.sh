#!/usr/bin/env bash
# Phase 1 of docs/platform/plan.md ("One repository"): imports Yukibana Papers and Yukibana Light, with their history,
# into this repository, on a branch made from main. Rerunnable: run it again with newer commits of either, and the
# branch is made afresh from them, with the hand edits it carried before re-applied on top.
#
#   scripts/import-monorepo.sh <papers-commit> <light-commit> [--base <rev>] [--branch <name>] [--edits-from <rev>]
#
# From a clean checkout of this repository, with git-filter-repo installed (`pip install git-filter-repo`) and Node 22.18
# or newer (step 5):
#
# 1. Papers (Yukibana-Ed/papers) at <papers-commit>, its whole history rewritten under papers/
#    (`git filter-repo --to-subdirectory-filter papers`), is merged into <base> with --allow-unrelated-histories. Its
#    messages' `#123` become `Yukibana-Ed/papers#123`, so that they still name Papers' pull requests.
# 2. Light (tothambrus11/yukibana-cloud) at <light-commit> is merged as it is, since its files are light/ and .github/
#    already. Where both repositories have a file, this repository's is kept: README.md, .gitignore (Light's entries are
#    in it already) and .github/dependabot.yml (Light's one entry, the workflows' actions, is in it already).
#    .gitattributes keeps ours and adds Light's lines, which name files under light/.
# 3. One commit puts what GitHub reads only at the root in place: Papers' workflows become
#    .github/workflows/papers-<name>.yml and its setup action .github/actions/papers-setup; its Dependabot file goes
#    (its entries are merged into the root's by a hand edit). Light's root CLAUDE.md goes (the root's says where Light's
#    guidance is), and its Nix shell (flake.nix, flake.lock, .envrc) moves to light/.
# 4. The hand edits: every commit after the last one this script made (step 3's, found by its `Imported-by:` trailer)
#    on the first-parent line of --edits-from (default: HEAD, the branch as it was), cherry-picked in order. A commit
#    that no longer applies stops the script with git's conflict: resolve it, `git cherry-pick --continue`, and push.
# 5. The check (.github/scripts/import-check.mts, which ci.yml runs too): it fails on a line of Papers' workflows that
#    still names the old repository's arrangement (its repository guard, the root's setup action, the environments
#    production and preview, a working directory outside papers/), which newer upstream commits can bring in past the
#    hand edits; fix it in a new hand edit on top. It also prints what Light's .gitignore and .github/dependabot.yml
#    have that ours, kept in step 2, lack.
#
# <papers-commit> and <light-commit> are full 40-hex commit ids, which the pull request records. Each is fetched from
# PAPERS_URL (default https://github.com/Yukibana-Ed/papers.git) and LIGHT_URL (default
# https://github.com/tothambrus11/yukibana-cloud.git); no tags are fetched. --base defaults to origin/main, --branch to
# the branch checked out. COMMIT_TRAILERS, if set, is appended to the message of each commit the script makes.
#
# The branch is reset: anything on it that is not a hand edit after step 3 is dropped. Pushing it needs
# `git push --force-with-lease`.
set -euo pipefail

# Run from a copy: resetting the branch replaces this file under a running bash, which reads a script as it goes.
if [ -z "${IMPORT_MONOREPO_COPY:-}" ]; then
    copy="$(mktemp "${TMPDIR:-/tmp}/import-monorepo.XXXXXX")"
    cp "$0" "$copy"
    IMPORT_MONOREPO_COPY="$copy" exec bash "$copy" "$@"
fi
trap 'rm -f "$IMPORT_MONOREPO_COPY"' EXIT

die() {
    echo "import-monorepo.sh: $*" >&2
    exit 1
}

PAPERS_URL="${PAPERS_URL:-https://github.com/Yukibana-Ed/papers.git}"
LIGHT_URL="${LIGHT_URL:-https://github.com/tothambrus11/yukibana-cloud.git}"
TRAILER='Imported-by: scripts/import-monorepo.sh'

papers=''
light=''
base='origin/main'
branch=''
edits_from='HEAD'
while [ $# -gt 0 ]; do
    case "$1" in
        --base) base="${2:?--base needs a revision}"; shift 2 ;;
        --branch) branch="${2:?--branch needs a name}"; shift 2 ;;
        --edits-from) edits_from="${2:?--edits-from needs a revision}"; shift 2 ;;
        -h | --help) sed -n '2,/^set -euo/p' "$IMPORT_MONOREPO_COPY" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
        -*) die "unknown option $1 (--help)" ;;
        *)
            if [ -z "$papers" ]; then papers="$1"
            elif [ -z "$light" ]; then light="$1"
            else die "one Papers commit and one Light commit (--help)"
            fi
            shift ;;
    esac
done
[[ "$papers" =~ ^[0-9a-f]{40}$ ]] || die "the Papers commit must be a full 40-hex commit id, not '$papers'"
[[ "$light" =~ ^[0-9a-f]{40}$ ]] || die "the Light commit must be a full 40-hex commit id, not '$light'"
git filter-repo --version >/dev/null 2>&1 || die "git filter-repo is needed: pip install git-filter-repo"

cd "$(git rev-parse --show-toplevel)"
if ! git diff --quiet || ! git diff --cached --quiet; then die "the working tree has changes: commit or stash them first"; fi
[ -z "$(git ls-files --others --exclude-standard)" ] || die "the working tree has untracked files: remove them first"
[ -n "$branch" ] || branch="$(git symbolic-ref --short HEAD 2>/dev/null)" || die "no branch is checked out: pass --branch"
base_id="$(git rev-parse --verify "$base^{commit}")" || die "no base $base (git fetch origin main?)"
from="$(git rev-parse --verify "$edits_from^{commit}")" || die "no commit $edits_from to take the hand edits from"

# The hand edits, before anything moves: the commits after this script's last one on the branch's first-parent line,
# the newest whose trailers hold $TRAILER exactly (a message that only mentions it is not one).
marker="$(git log --first-parent --format='%H%x09%(trailers:key=Imported-by,valueonly,separator=%x09)' "$from" |
    awk -F '\t' -v want="${TRAILER#Imported-by: }" '!found { for (i = 2; i <= NF; i++) if ($i == want) { print $1; found = 1; break } }')"
edits=()
if [ -n "$marker" ]; then
    mapfile -t edits < <(git rev-list --reverse --first-parent --no-merges "$marker..$from")
fi
echo "import-monorepo.sh: ${#edits[@]} hand edits to re-apply${marker:+ (after $marker)}"

work="$(mktemp -d "${TMPDIR:-/tmp}/import-monorepo.XXXXXX")"
trap 'rm -f "$IMPORT_MONOREPO_COPY"; rm -rf "$work"' EXIT

commit_message() { # subject, body
    printf '%s\n\n%s\n\n%s\n' "$1" "$2" "$TRAILER"
    [ -z "${COMMIT_TRAILERS:-}" ] || printf '%s\n' "$COMMIT_TRAILERS"
}

# 1. Papers, under papers/.
echo "import-monorepo.sh: Papers $papers, rewritten under papers/"
git init -q "$work/papers"
git -C "$work/papers" fetch -q --no-tags "$PAPERS_URL" "$papers"
git -C "$work/papers" checkout -q -b import "$papers"
# A message's `#123` names a pull request or issue of Yukibana-Ed/papers, which here would link to this repository's.
printf '%s\n' 'regex:(?<![\w/.-])#([0-9]+)\b==>Yukibana-Ed/papers#\1' >"$work/messages"
(cd "$work/papers" && git filter-repo --force --quiet --to-subdirectory-filter papers --replace-message "$work/messages" --refs import)
git fetch -q --no-tags "$work/papers" +refs/heads/import:refs/import/papers
echo "import-monorepo.sh: Light $light"
git fetch -q --no-tags "$LIGHT_URL" "$light"
git cat-file -e "$light^{commit}" || die "$LIGHT_URL has no commit $light"

git checkout -q -B "$branch" "$base_id"
git merge -q --no-ff --allow-unrelated-histories refs/import/papers -m "$(commit_message \
    'Import Yukibana Papers under papers/' \
    "Yukibana-Ed/papers at $papers, its history rewritten under papers/ with git filter-repo --to-subdirectory-filter papers.")"

# 2. Light, as it is.
git merge -q --no-ff --allow-unrelated-histories --no-commit "$light" >/dev/null 2>&1 || true
git rev-parse -q --verify MERGE_HEAD >/dev/null || die "merging Light $light did not start"
for f in README.md .gitignore .github/dependabot.yml; do
    if git cat-file -e "HEAD:$f" 2>/dev/null; then
        git checkout -q HEAD -- "$f"
    fi
done
{
    git show HEAD:.gitattributes
    echo
    echo "# Yukibana Light's (from tothambrus11/yukibana-cloud)."
    git show "$light:.gitattributes" | grep -v '^# Stores text files\|^\* text=auto'
} >.gitattributes
git add .gitattributes
conflicted="$(git diff --name-only --diff-filter=U)"
[ -z "$conflicted" ] || die "merging Light left conflicts this script does not resolve: $conflicted"
git commit -q -m "$(commit_message \
    'Import Yukibana Light as it is' \
    "tothambrus11/yukibana-cloud at $light: its files are light/ and .github/ already. Where both have a file, ours is kept (README.md, .gitignore, .github/dependabot.yml), and .gitattributes adds Light's lines.")"

# 3. What GitHub reads only at the root, in place.
mkdir -p .github/workflows .github/actions
for f in papers/.github/workflows/*.yml; do
    git mv "$f" ".github/workflows/papers-$(basename "$f")"
done
git mv papers/.github/actions/setup .github/actions/papers-setup
git rm -q papers/.github/dependabot.yml
git rm -q CLAUDE.md
for f in flake.nix flake.lock .envrc; do
    git mv "$f" "light/$f"
done
git commit -q -m "$(commit_message \
    'Move the imported workflows, actions and root files into place' \
    "Papers' workflows become .github/workflows/papers-<name>.yml and its setup action .github/actions/papers-setup; its Dependabot entries go to the root's. Light's root CLAUDE.md goes, and its Nix shell moves to light/.")"

# 4. The hand edits.
if [ "${#edits[@]}" -gt 0 ]; then
    echo "import-monorepo.sh: re-applying ${#edits[@]} hand edits"
    git cherry-pick "${edits[@]}" || die "a hand edit no longer applies: resolve it, git cherry-pick --continue, then push"
fi

# 5. The check.
node .github/scripts/import-check.mts --light "$light" ||
    die "Papers' workflows still name the old repository's arrangement (above): fix them in a new hand edit, then push"
echo "import-monorepo.sh: $branch is Papers $papers and Light $light on $base ($base_id), with ${#edits[@]} hand edits"
