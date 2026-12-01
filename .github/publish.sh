#!/usr/bin/env bash
# Runs after the admin chatbot. Merges Claude's branch into main when it only changed files under public/,
# then comments on the issue with the result and this run's usage (read by the admin page's usage panel).
set -u
R="$GITHUB_REPOSITORY"
status="No changes were made to the site."

if [ -n "${BRANCH:-}" ]; then
  files=$(gh api "repos/$R/compare/main...$BRANCH" --jq '.files[].filename' 2>/dev/null || true)
  if [ -z "$files" ]; then
    status="No changes were made to the site."
  elif echo "$files" | grep -qv '^public/'; then
    status="⚠️ Not published: the change touched files outside public/ ($(echo "$files" | tr '\n' ' ')). It is on branch $BRANCH for review."
  elif gh api "repos/$R/merges" -f base=main -f head="$BRANCH" -f commit_message="Admin chatbot: publish $BRANCH" >/dev/null; then
    status="✅ Published to the live site. It updates in about a minute."
    gh api -X DELETE "repos/$R/git/refs/heads/$BRANCH" >/dev/null 2>&1 || true
  else
    status="⚠️ Could not publish automatically (probably a conflict with another change). It is on branch $BRANCH."
  fi
fi

usage=""
if [ -n "${EXEC:-}" ] && [ -f "$EXEC" ]; then
  usage=$(jq -c '[.[] | select(.type == "result")] | last | {
    cost: (.total_cost_usd // 0),
    tokens: ((.usage.input_tokens // 0) + (.usage.output_tokens // 0) + (.usage.cache_read_input_tokens // 0) + (.usage.cache_creation_input_tokens // 0)),
    seconds: (((.duration_ms // 0) / 1000) | floor)
  }' "$EXEC" 2>/dev/null || true)
fi
[ -z "$usage" ] || [ "$usage" = "null" ] && usage='{"cost":0,"tokens":0,"seconds":0}'
line=$(echo "$usage" | jq -r '"This run used \(.tokens) tokens (about $\((.cost * 100 | round) / 100) at API prices) in \(.seconds)s."')

gh issue comment "$ISSUE" --repo "$R" --body "$status
$line
<!-- usage $usage -->"
