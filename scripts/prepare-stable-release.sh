#!/usr/bin/env bash
# Only a deliberately versioned main-branch release may reserve a stable tag.
set -euo pipefail
if [[ "${GITHUB_REF:-}" != refs/heads/main || "$(git rev-parse HEAD)" != "${GITHUB_SHA:-}" ]]; then
  echo "::error::Stable release requires the exact main-branch checkout."
  exit 1
fi
version=$(node -p "require('./package.json').version")
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "::error::Stable release requires an explicitly bumped stable version."
  exit 1
fi
tag="v$version"
# Do not create an older Stable draft even if that version never had a tag.
tags=$(git ls-remote --tags origin 'refs/tags/v*')
newest=$(printf '%s\n' "$tags" | awk '$2 ~ /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+$/ {sub(/^refs\/tags\/v/, "", $2); print $2}' | sort -V | tail -n1)
if [[ -n "$newest" && "$(printf '%s\n%s\n' "$newest" "$version" | sort -V | tail -n1)" != "$version" ]]; then
  echo "::error::Stable version $version is older than $newest."
  exit 1
fi
# Allow annotated tags only when their peeled commit is exactly this checkout.
# Never move an existing tag, and never rebuild a different commit at the same version.
remote=$(git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}")
if [[ -z "$remote" ]]; then
  if gh release view "$tag" >/dev/null 2>&1; then
    echo "::error::Release $tag already exists without its expected tag."
    exit 1
  fi
  git push origin "$GITHUB_SHA:refs/tags/$tag"
else
  existing=$(printf '%s\n' "$remote" | awk '/\^\{\}$/ {print $1; found=1} !/\^\{\}$/ {plain=$1} END {if (!found) print plain}')
  if [[ "$existing" != "$GITHUB_SHA" ]]; then
    echo "::error::Stable tag $tag is already assigned to another commit. Bump the version before release."
    exit 1
  fi
fi
# A prior failure or a partially published same-commit release can be resumed.
if release=$(gh release view "$tag" --json isPrerelease 2>/dev/null); then
  printf '%s' "$release" | node -e "const fs=require('node:fs');if(JSON.parse(fs.readFileSync(0,'utf8')).isPrerelease!==false)throw Error('Existing tag is not a stable release')"
else
  gh release create "$tag" --draft --verify-tag --title "Atlas $version" --generate-notes
fi
printf 'version=%s\ntag=%s\n' "$version" "$tag" >> "$GITHUB_OUTPUT"
