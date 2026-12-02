#!/usr/bin/env bash
# Uses a running Shoebox the way a new user would: first-run setup, upload, browse, thumbnail.
# Usage: .github/smoke-test.sh [base-url]
set -euo pipefail
BASE="${1:-http://localhost:8080}"
JAR="$(mktemp)"; trap 'rm -f "$JAR"' EXIT
PHOTO="$(dirname "$0")/fixtures/photo.jpg"
pass() { echo "ok   $1"; }
fail() { echo "FAIL $1"; exit 1; }
expect() { [ "$2" = "$3" ] && pass "$1" || fail "$1 (expected $3, got $2)"; }

expect "health"                    "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/health")" 200
expect "web page loads"            "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")" 200
expect "fresh install asks setup"  "$(curl -s "$BASE/api/auth/state" | jq -r .setupRequired)" true
expect "library locked before setup" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/assets")" 401

PASSWORD="smoke-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
CREDENTIALS="$(jq -nc --arg p "$PASSWORD" '{username: "smoke", password: $p}')"
expect "create account"            "$(curl -s -o /dev/null -w '%{http_code}' -c "$JAR" -H 'Content-Type: application/json' \
  -d "$CREDENTIALS" "$BASE/api/auth/setup")" 201

UPLOAD="$(curl -s -b "$JAR" -X POST -T "$PHOTO" -H 'Content-Type: image/jpeg' -H 'X-Filename: photo.jpg' "$BASE/api/assets")"
expect "upload photo"              "$(echo "$UPLOAD" | jq -r .status)" created
expect "reads EXIF date"           "$(echo "$UPLOAD" | jq -r .asset.takenAt)" 2024-07-14T18:30:00
expect "makes thumbnail"           "$(echo "$UPLOAD" | jq -r .asset.hasThumb)" true
ID="$(echo "$UPLOAD" | jq -r .asset.id)"

expect "photo in timeline"         "$(curl -s -b "$JAR" "$BASE/api/assets" | jq -r '.assets | length')" 1
expect "thumbnail served"          "$(curl -s -b "$JAR" -o /dev/null -w '%{http_code} %{content_type}' "$BASE/api/assets/$ID/thumb")" "200 image/webp"
expect "duplicate detected"        "$(curl -s -b "$JAR" -X POST -T "$PHOTO" -H 'Content-Type: image/jpeg' -H 'X-Filename: again.jpg' "$BASE/api/assets" | jq -r .status)" duplicate
echo "All checks passed."
