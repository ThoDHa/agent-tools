#!/usr/bin/env bash
# The carried-history audit: re-verifies agent-tools' carried history
# against the same defined bar the unit-2 audit applied, as the tracked
# mechanical procedure (the disposition ruling: both audit applications
# run the same script, so the records stay diffable).
#
# The defined bar (AGENTTOOLS-2 plan, Technical Approach):
#   Blocking classes:
#     (1) credential-shaped content: a mechanical secret-pattern scan
#         over every carried blob and diff;
#     (2) private board or session data: content originating from the
#         store's data surfaces (board slices, dashboards, reports,
#         events, claims, session records) or fixture/embedded text
#         mirroring real board data;
#     (3) any author or committer identity other than the identity
#         dotfiles' public history already carries.
#   Non-blocking classes, each recorded with its reason:
#     - the /home/khave username path embedded as the TASKS_DEV_ROOT
#       default (dotfiles' tracked files already embed the same path);
#     - TASKS-NN references in carried commit messages (descriptors of
#       the transferred code's own development, contentless without the
#       board data that never rides);
#     - the shared author identity itself.
#
# Usage: tests/history-audit/run-history-audit.sh [--repo <path>]
# Exit 0 = audit clean (or non-blocking findings, each recorded with its
# reason); exit 1 = a blocking finding; exit 2 = usage/instrument error.

set -euo pipefail

REPO="$(git rev-parse --show-toplevel)"
while [ $# -gt 0 ]; do
    case "$1" in
        --repo) REPO="$2"; shift 2 ;;
        *) echo "usage: $0 [--repo <path>]" >&2; exit 2 ;;
    esac
done

cd "$REPO"

# The shared public identity dotfiles' history carries (the two source
# repos shared one author identity at the transfer, so this allowlist is
# the complete set of sanctioned identities).
IDENTITY_NAME="Tho Ha"
IDENTITY_EMAIL="ThoDHa@users.noreply.github.com"

blocking=0
nonblocking=0
declare -a findings=()

record_blocking() { findings+=("BLOCKING: $1"); blocking=$((blocking + 1)); }
record_nonblocking() { findings+=("non-blocking: $1"); nonblocking=$((nonblocking + 1)); }

# ── Class 3: identity allowlist ───────────────────────────────────────────────
# Every author and committer identity in the carried history must match
# the shared public identity exactly.
while IFS='|' read -r hash an ae cn ce; do
    if [ "$an" != "$IDENTITY_NAME" ] || [ "$ae" != "$IDENTITY_EMAIL" ] \
        || [ "$cn" != "$IDENTITY_NAME" ] || [ "$ce" != "$IDENTITY_EMAIL" ]; then
        record_blocking "identity $hash: author $an <$ae> committer $cn <$ce> outside the shared public identity"
    fi
done < <(git log --format='%H|%an|%ae|%cn|%ce')

# ── Class 1: credential-shaped content over every carried blob and diff ──────
# The mechanical secret battery runs over (a) every introduced line in
# the full patch history and (b) every blob at HEAD. A match is a
# blocking candidate; each recorded match names the commit and the
# pattern class. The battery keys on high-confidence secret shapes, so a
# real-looking hit is a finding, not a style warning. A hit whose value
# self-identifies as a synthetic test constant (the fixture suites'
# tok-*/SUITE-*/-masked/-replay/-arming shapes) is recorded non-blocking
# with that reason.
SECRET_PATTERNS=(
    'AKIA[0-9A-Z]{16}'
    'ghp_[A-Za-z0-9]{36}'
    'gh[ousr]_[A-Za-z0-9]{36}'
    'github_pat_[A-Za-z0-9_]{22,}'
    '(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9]{20,}'
    'xox[baprs]-[A-Za-z0-9-]{10,}'
    '-----BEGIN [A-Z ]*PRIVATE KEY-----'
    '(password|passwd|secret|token|api[_-]?key)[[:space:]]*[=:][[:space:]]*["'\''][A-Za-z0-9/+_.=-]{20,}["'\'']'
    '(password|passwd|secret|token|api[_-]?key)[[:space:]]*[=:][[:space:]]*[A-Za-z0-9/+_=-]{20,}'
    'https://[a-zA-Z0-9._-]*hooks\.slack\.com/services/[A-Za-z0-9/+]+'
)
secret_regex="$(IFS='|'; echo "${SECRET_PATTERNS[*]}")"

# (a) the full patch history, additions only (a blob's content enters
# the history through some diff, so the additions cover every blob).
# Diff headers (+++) are metadata, not content, and are skipped.
while IFS= read -r line; do
    hash="${line%%:*}"
    body="${line#*:}"
    case "$body" in
        *tok-*|*SUITE-*|*-masked*|*-replay*|*-arming*|*adversarial*)
            record_nonblocking "synthetic test constant introduced in $hash (fixture-suite value, self-labeled): ${body:0:70}" ;;
        *)
            record_blocking "credential-shaped content introduced in $hash: ${body:0:80}" ;;
    esac
done < <(git log -p --no-color --unified=0 2>/dev/null \
    | awk '/^commit [0-9a-f]{40}/{h=$2} /^\+\+\+/{next} /^\+/{if (h != "") print h":"substr($0,2)}' \
    | grep -E "$secret_regex" || true)

# (b) every blob at HEAD (belt for anything the diff walk's unified
# context could skip).
while IFS= read -r hit; do
    case "$hit" in
        *tok-*|*SUITE-*|*-masked*|*-replay*|*-arming*|*adversarial*)
            record_nonblocking "synthetic test constant at HEAD (fixture-suite value, self-labeled): ${hit:0:90}" ;;
        *)
            record_blocking "credential-shaped content at HEAD: ${hit:0:100}" ;;
    esac
done < <(git grep -nI -E "$secret_regex" HEAD -- 2>/dev/null | sed 's/^HEAD://' || true)

# ── Class 2: private board or session data ───────────────────────────────────
# (a) store board-shape files: any history path that is a store board
# surface (a slice current/ task file, a derived dashboard at a store
# root, an events/claims/reports record). The transferred code never
# carries real board files; the battery's fixture boards live in temp
# dirs and enter no repo path, so any hit is a real carry.
while IFS= read -r entry; do
    hash="${entry%%:*}"
    path="${entry#*:}"
    record_blocking "store board-surface file carried in $hash: $path"
done < <(git log --all --raw --no-color --format='commit %H' 2>/dev/null \
    | awk '/^commit [0-9a-f]{40}/{h=$2} /^[[:digit:]]/{path=$NF; if (h != "") print h":"path}' \
    | grep -E '(^|/)(current/[^/]+\.md|dashboard\.md|events/|claims/|reports/.*\.md$|\.tasks/)' \
    | grep -vE '(^|/)tests?/|(^|/)docs/|(^|/)fixtures?/' || true)

# (b) session-record introductions outside the sanctioned synthetic
# fixture home: real session jsonl carries a type/version session record
# shape with a host session UUID; the synthetic fixtures under
# tests/task-metrics/fixtures/ mirror the shape with manufactured data
# (the unit-2 audit sanctioned them; the match inside that home is
# recorded non-blocking with that reason).
session_hits="$(git log -p --no-color --unified=0 2>/dev/null \
    | awk '/^commit [0-9a-f]{40}/{h=$2} /^\+\+\+ \+b\//{p=$2} /^\+\{"type":"(session|user|assistant)"/{if (h != "" && p != "") print h" "p}' || true)"
if [ -n "$session_hits" ]; then
while IFS= read -r entry; do
    hash="${entry%% *}"
    path="${entry#* }"
    case "$path" in
        tests/task-metrics/fixtures/*)
            record_nonblocking "session-record shape in $hash at $path: synthetic fixture (manufactured session data, sanctioned at the unit-2 audit)" ;;
        *)
            record_blocking "session-record content introduced in $hash at $path (outside the sanctioned fixture home)" ;;
    esac
done <<<"$session_hits"
fi

# ── Non-blocking classes, recorded with their reasons ────────────────────────
# The username path: the TASKS_DEV_ROOT default and the sanctioned
# permission-rule resource patterns carry /home/khave; dotfiles' public
# history embeds the same path, so no new exposure rides.
username_hits="$(git grep -nI -F '/home/khave' HEAD -- 2>/dev/null | wc -l || true)"
if [ "${username_hits:-0}" -gt 0 ]; then
    record_nonblocking "$username_hits HEAD lines carry the /home/khave path (the TASKS_DEV_ROOT default and the sanctioned fixture resource patterns; dotfiles' public history embeds the same path, no new exposure)"
fi
# TASKS-NN references in carried commit messages: descriptors of the
# transferred code's own development, contentless without the board data.
tasks_refs="$(git log --format='%s|%b' 2>/dev/null | grep -cE 'TASKS-[0-9]+' || true)"
if [ "${tasks_refs:-0}" -gt 0 ]; then
    record_nonblocking "$tasks_refs commit messages reference TASKS-NN (the transferred code's own development descriptors; contentless without the board data, which never rides)"
fi

# ── Verdict ───────────────────────────────────────────────────────────────────
commits="$(git rev-list --count HEAD)"
echo "Audited repository: $REPO"
echo "Commits in the carried history: $commits"
echo "Blocking findings: $blocking"
echo "Non-blocking findings (recorded with reasons): $nonblocking"
if [ ${#findings[@]} -gt 0 ]; then
    printf '%s\n' "${findings[@]}"
fi
if [ "$blocking" -gt 0 ]; then
    echo "VERDICT: FAIL — blocking findings above"
    exit 1
fi
echo "VERDICT: PASS — the carried history is clean against the defined bar"
