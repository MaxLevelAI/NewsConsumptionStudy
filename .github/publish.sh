#!/usr/bin/env bash
# Runs (from a fresh checkout of main) after the admin chatbot. Merges Claude's branch into main only when every
# changed path, old and new names included, is under public/. Then comments on the issue with the result and usage
# (the admin page's usage panel reads the hidden usage marker).
set -u
R="$GITHUB_REPOSITORY"
status="No changes were made to the site."

if [ -n "${BRANCH:-}" ]; then
  cmp=$(gh api "repos/$R/compare/main...$BRANCH" 2>/dev/null || echo '{}')
  count=$(echo "$cmp" | jq '.files | length // 0')
  # Every path the change touches, including the old name of renamed files.
  outside=$(echo "$cmp" | jq -r '.files[]? | .filename, (.previous_filename // empty)' | grep -v '^public/' || true)
  if [ "$count" -eq 0 ]; then
    status="No changes were made to the site."
  elif [ "$count" -ge 300 ]; then # the compare API lists at most 300 files
    status="⚠️ Not published: the change is too large to check automatically. It is on branch $BRANCH for review."
  elif [ -n "$outside" ]; then
    status="⚠️ Not published: the change touched files outside public/ ($(echo "$outside" | tr '\n' ' ')). It is on branch $BRANCH for review."
  elif gh api "repos/$R/merges" -f base=main -f head="$BRANCH" -f commit_message="Admin chatbot: publish $BRANCH" >/dev/null; then
    status="✅ Published to the live site. It updates in about a minute."
    gh api -X DELETE "repos/$R/git/refs/heads/$BRANCH" >/dev/null 2>&1 || true
  else
    status="⚠️ Could not publish automatically (probably a conflict with another change). It is on branch $BRANCH."
  fi
fi

usage=$(echo "${USAGE:-}" | jq -c '{cost: (.cost // 0), tokens: (.tokens // 0), seconds: (.seconds // 0)}' 2>/dev/null || true)
[ -n "$usage" ] || usage='{"cost":0,"tokens":0,"seconds":0}'
line=$(echo "$usage" | jq -r '"This run used \(.tokens) tokens (about $\((.cost * 100 | round) / 100) at API prices) in \(.seconds)s."')

gh issue comment "$ISSUE" --repo "$R" --body "$status
$line
<!-- usage $usage -->"
