#!/usr/bin/env bash
# `wrangler d1 ...` with retries. Cloudflare's D1 API fails now and then with a
# transient internal error (on 2026-12-07, "completeMultipartUpload ... (10001)"
# during an export stopped a whole A股 run at its first step). Every D1 step in
# these workflows is safe to repeat: exports overwrite their output file, and
# pushes are INSERT OR IGNORE / INSERT OR REPLACE, DELETE or CREATE IF NOT EXISTS.
#
#   bash .github/scripts/d1.sh export insider --remote --no-schema --output=dump.sql
set -u
for try in 1 2 3; do
  npx --yes wrangler@3 d1 "$@" && exit 0
  if [ "$try" -lt 3 ]; then
    echo "::warning::wrangler d1 $1 failed (try $try of 3); retrying in $((try * 20))s"
    sleep $((try * 20))
  fi
done
exit 1
