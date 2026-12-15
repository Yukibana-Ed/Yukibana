#!/usr/bin/env bash
# Phase 1 of docs/platform/plan.md ("One repository"): imports Yukibana Papers and Yukibana Light, with their history,
# into this repository, on a branch made from main. Rerunnable: run it again with newer commits of either, and the
# branch is made afresh from them, with the hand edits it carried before re-applied on top.
#
#   scripts/import-monorepo.sh <papers-commit> <light-commit> [--base <rev>] [--branch <name>] [--edits-from <rev>]
#                              [--accept-root-changes]
#
# From a clean checkout of this repository, with git-filter-repo installed (`pip install git-filter-repo`) and Node 22.18
# or newer (steps 1 and 5):
#
# 0. Refusals, before anything moves. Each commit must be on its repository's `main` (git merge-base --is-ancestor).
#    The hand edits (step 4) must hold no merge commit. The root files the import keeps ours of or drops (Light's
#    README.md, CLAUDE.md, .gitignore and .github/dependabot.yml; Papers' .github/dependabot.yml) must be as they were
#    at the commits the previous run imported, which its first two commits name: a change to any of them is shown as a
#    diff and stops the script, until a person has carried it over in a hand edit (or decided not to) and passes
#    --accept-root-changes. With no previous run to compare with, the flag is needed too.
# 1. Papers (Yukibana-Ed/papers) at <papers-commit>, its whole history rewritten under papers/
#    (`git filter-repo --to-subdirectory-filter papers`), is merged into <base> with --allow-unrelated-histories. In its
#    messages, a `#123` that names one of Papers' pull requests becomes `Yukibana-Ed/papers#123`
#    (.github/scripts/import-messages.mts says which do). The script prints how many it changed and left, by why, and
#    writes every one to IMPORT_MONOREPO_REFERENCES=<file> if that is set.
# 2. Light (tothambrus11/yukibana-cloud) at <light-commit> is merged as it is, since its files are light/ and .github/
#    already. Where both repositories have a file, this repository's is kept: README.md, .gitignore (Light's entries are
#    in it already) and .github/dependabot.yml (Light's one entry, the workflows' actions, is in it already).
#    .gitattributes keeps ours and adds Light's lines, which name files under light/.
# 3. One commit puts what GitHub reads only at the root in place: Papers' workflows (*.yml) become
#    .github/workflows/papers-<name>.yml and each of its actions .github/actions/papers-<name>; its Dependabot file goes
#    (its entries are merged into the root's by a hand edit). Anything else left under papers/.github/ but its scripts/
#    (a .yaml workflow, CODEOWNERS, a template) stops the script. Light's root CLAUDE.md goes (the root's says where
#    Light's guidance is), and its Nix shell (flake.nix, flake.lock, .envrc) moves to light/.
# 4. The hand edits: every commit after the last one this script made (step 3's, found by its `Imported-by:` trailer)
#    on the first-parent line of --edits-from (default: HEAD, the branch as it was), cherry-picked in order. A commit
#    that no longer applies stops the script with git's conflict: resolve it, `git cherry-pick --continue`, and push.
# 5. The check (.github/scripts/import-check.mts, which ci.yml runs too) fails on anything the import left that names
#    the old repositories' arrangement: a line of Papers' workflows (its repository guard, the root's setup action, the
#    environments production and preview, a working directory outside papers/); a path filter, local `uses:`,
#    hashFiles(), artifact or cache path, or run step of Papers' workflows and actions outside papers/; a file left
#    under papers/.github/; a file of Light's outside what steps 2 and 3 place. Newer upstream commits can bring such
#    things in past the hand edits: fix them in a new hand edit on top. It also prints what Light's .gitignore and
#    .github/dependabot.yml have that ours, kept in step 2, lack.
#
# <papers-commit> and <light-commit> are full 40-hex commit ids, which the pull request records. Each is fetched, with
# its repository's main, from PAPERS_URL (default https://github.com/Yukibana-Ed/papers.git) and LIGHT_URL (default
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
accept_root_changes=''
while [ $# -gt 0 ]; do
    case "$1" in
        --base) base="${2:?--base needs a revision}"; shift 2 ;;
        --branch) branch="${2:?--branch needs a name}"; shift 2 ;;
        --edits-from) edits_from="${2:?--edits-from needs a revision}"; shift 2 ;;
        --accept-root-changes) accept_root_changes=1; shift ;;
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
    # A cherry-pick of the first-parent line would drop what a merge brought in: refuse one.
    merges="$(git rev-list --first-parent --min-parents=2 "$marker..$from" | tr '\n' ' ')"
    [ -z "$merges" ] ||
        die "the hand edits after $marker hold merge commits, which this script would drop: ${merges% }. Make them single-parent commits on $marker first"
    mapfile -t edits < <(git rev-list --reverse --first-parent "$marker..$from")
fi
echo "import-monorepo.sh: ${#edits[@]} hand edits to re-apply${marker:+ (after $marker)}"

work="$(mktemp -d "${TMPDIR:-/tmp}/import-monorepo.XXXXXX")"
trap 'rm -f "$IMPORT_MONOREPO_COPY"; rm -rf "$work"' EXIT
# The rewrite of Papers' messages, read before the branch moves, from the branch as it is.
cp .github/scripts/import-messages.mts "$work/import-messages.mts" 2>/dev/null ||
    die "no .github/scripts/import-messages.mts in this checkout: run the script from the import branch"

# 0. The commits the previous run imported, named by its first two commits: the marker's first parent merged Light,
#    and that commit's first parent merged Papers.
previous_papers=''
previous_light=''
if [ -n "$marker" ]; then
    previous_light="$(git log -1 --format=%B "$marker^1" | sed -n 's/^tothambrus11\/yukibana-cloud at \([0-9a-f]\{40\}\)[:,. ].*/\1/p' | head -n 1)"
    previous_papers="$(git log -1 --format=%B "$marker^1^1" | sed -n 's/^Yukibana-Ed\/papers at \([0-9a-f]\{40\}\)[:,. ].*/\1/p' | head -n 1)"
fi
if [ -z "$previous_papers" ] || [ -z "$previous_light" ]; then
    [ -n "$accept_root_changes" ] ||
        die "no previous import to compare the root files with: compare them by hand, then pass --accept-root-changes"
    echo "import-monorepo.sh: no previous import: the root files are not compared (--accept-root-changes)"
else
    echo "import-monorepo.sh: the previous run imported Papers $previous_papers and Light $previous_light"
fi

# Fetches <commit> and main from <url> into the repository <dir>, and refuses a commit that main does not contain.
fetch_on_main() { # dir, url, commit, name
    git -C "$1" fetch -q --no-tags "$2" "$3" "+refs/heads/main:refs/import/main" || die "fetching $4 $3 and main from $2 failed"
    git -C "$1" cat-file -e "$3^{commit}" 2>/dev/null || die "$2 has no commit $3"
    git -C "$1" merge-base --is-ancestor "$3" refs/import/main ||
        die "$4 $3 is not on the main of $2 ($(git -C "$1" rev-parse refs/import/main)): import only what main has"
    git -C "$1" update-ref -d refs/import/main
}

# Shows the diff of <files> between the previous commit and this one, if any, and counts it as a root change.
root_changes=0
compare_root() { # dir, url, name, previous, commit, files...
    local dir="$1" url="$2" name="$3" previous="$4" commit="$5"
    shift 5
    [ -n "$previous" ] || return 0
    git -C "$dir" fetch -q --no-tags "$url" "$previous" || die "fetching $name $previous, the previous import, from $url failed"
    if ! git -C "$dir" diff --quiet "$previous" "$commit" -- "$@"; then
        echo "import-monorepo.sh: $name's root files that the import keeps ours of or drops changed since $previous:" >&2
        git -C "$dir" --no-pager diff "$previous" "$commit" -- "$@" >&2
        root_changes=1
    fi
}

git init -q "$work/papers"
fetch_on_main "$work/papers" "$PAPERS_URL" "$papers" Papers
fetch_on_main . "$LIGHT_URL" "$light" Light
compare_root "$work/papers" "$PAPERS_URL" Papers "$previous_papers" "$papers" .github/dependabot.yml
compare_root . "$LIGHT_URL" Light "$previous_light" "$light" README.md CLAUDE.md .gitignore .github/dependabot.yml
if [ "$root_changes" = 1 ]; then
    [ -n "$accept_root_changes" ] ||
        die "root files changed upstream (above): carry what matters into ours in a hand edit, then rerun with --accept-root-changes"
    echo "import-monorepo.sh: root files changed upstream (above), accepted (--accept-root-changes)"
fi

commit_message() { # subject, body
    printf '%s\n\n%s\n\n%s\n' "$1" "$2" "$TRAILER"
    [ -z "${COMMIT_TRAILERS:-}" ] || printf '%s\n' "$COMMIT_TRAILERS"
}

# 1. Papers, under papers/.
echo "import-monorepo.sh: Papers $papers, rewritten under papers/"
git -C "$work/papers" checkout -q -b import "$papers"
# A message's `#123` that names a pull request or issue of Yukibana-Ed/papers would link to this repository's here.
# Each message goes through import-messages.mts, which says which do; one that is not UTF-8 stops filter-repo.
cat >"$work/callback.py" <<CALLBACK
import subprocess
commit.message.decode('utf-8')
args = ['node', '$work/import-messages.mts', '--commit', commit.original_id.decode(), '--log', '$work/references.tsv']
if commit.author_name == b'dependabot[bot]':
    args.append('--dependabot')
commit.message = subprocess.run(args, input=commit.message, stdout=subprocess.PIPE, check=True).stdout
CALLBACK
: >"$work/references.tsv"
(cd "$work/papers" && git filter-repo --force --quiet --to-subdirectory-filter papers --commit-callback "$work/callback.py" --refs import)
echo "import-monorepo.sh: Papers' messages: $(awk -F '\t' '$4 != ""' "$work/references.tsv" | wc -l) references rewritten, $(awk -F '\t' '$4 == ""' "$work/references.tsv" | wc -l) left; by why:"
cut -f5 "$work/references.tsv" | sort | uniq -c | sed 's/^ */    /'
[ -z "${IMPORT_MONOREPO_REFERENCES:-}" ] || cp "$work/references.tsv" "$IMPORT_MONOREPO_REFERENCES"
git fetch -q --no-tags "$work/papers" +refs/heads/import:refs/import/papers
echo "import-monorepo.sh: Light $light"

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
    [ -e "$f" ] || continue
    to=".github/workflows/papers-$(basename "$f")"
    [ ! -e "$to" ] || die "$f would replace $to"
    git mv "$f" "$to"
done
for d in papers/.github/actions/*/; do
    [ -e "$d" ] || continue
    to=".github/actions/papers-$(basename "$d")"
    [ ! -e "$to" ] || die "$d would replace $to"
    git mv "${d%/}" "$to"
done
if [ -e papers/.github/dependabot.yml ]; then
    git rm -q papers/.github/dependabot.yml
fi
left="$(git ls-files papers/.github | grep -v '^papers/\.github/scripts/' | tr '\n' ' ' || true)"
[ -z "$left" ] || die "Papers has files under .github/ that GitHub reads only at the root, and that this script places nowhere: ${left% }"
git rm -q CLAUDE.md
for f in flake.nix flake.lock .envrc; do
    git mv "$f" "light/$f"
done
git commit -q -m "$(commit_message \
    'Move the imported workflows, actions and root files into place' \
    "Papers' workflows become .github/workflows/papers-<name>.yml and its actions .github/actions/papers-<name>; its Dependabot entries go to the root's. Light's root CLAUDE.md goes, and its Nix shell moves to light/.")"

# 4. The hand edits.
if [ "${#edits[@]}" -gt 0 ]; then
    echo "import-monorepo.sh: re-applying ${#edits[@]} hand edits"
    git cherry-pick "${edits[@]}" || die "a hand edit no longer applies: resolve it, git cherry-pick --continue, then push"
fi

# 5. The check.
node .github/scripts/import-check.mts --light "$light" ||
    die "the import leaves what names the old repositories' arrangement (above): fix it in a new hand edit, then push"
echo "import-monorepo.sh: $branch is Papers $papers and Light $light on $base ($base_id), with ${#edits[@]} hand edits"
