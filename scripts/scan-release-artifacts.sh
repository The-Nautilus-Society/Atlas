#!/usr/bin/env bash
# Shared report/strict-mode scan; publication remains in the calling workflow.
set +e
shopt -s nullglob globstar
files=(scan/**/*.exe scan/**/*.zip scan/**/*.AppImage scan/**/*.deb scan/**/*.pacman)
if [ ${#files[@]} -eq 0 ]; then
  echo "No release artifacts were downloaded to scan." | tee -a "$GITHUB_STEP_SUMMARY"
  echo "detections=0" >> "$GITHUB_OUTPUT"
  if [ "$FAIL_ON_DETECTION" = true ]; then exit 1; fi
  exit 0
fi

echo "## ClamAV scan results" >> "$GITHUB_STEP_SUMMARY"
echo "" >> "$GITHUB_STEP_SUMMARY"
echo "| Artifact | SHA-256 | Result |" >> "$GITHUB_STEP_SUMMARY"
echo "| --- | --- | --- |" >> "$GITHUB_STEP_SUMMARY"

total_infected=0
scan_errors=0
for f in "${files[@]}"; do
  sha=$(sha256sum "$f" | awk '{print $1}')
  out=$(clamscan --no-summary --stdout "$f" 2>&1)
  code=$?
  name=$(basename "$f")
  if [ $code -eq 0 ]; then
    result="✅ Clean"
  elif [ $code -eq 1 ]; then
    sig=$(echo "$out" | grep -o ': .* FOUND' | sed 's/^: //; s/ FOUND$//' | paste -sd '; ' -)
    result="🚨 INFECTED — ${sig:-detection}"
    total_infected=$((total_infected + 1))
  else
    result="⚠️ Scan error (exit $code)"
    scan_errors=$((scan_errors + 1))
  fi
  echo "| \`$name\` | \`$sha\` | $result |" >> "$GITHUB_STEP_SUMMARY"
  echo "$name  $sha  $result"
done

echo "" >> "$GITHUB_STEP_SUMMARY"
echo "_For a multi-engine view, submit an artifact's SHA-256 at https://www.virustotal.com/gui/search_ ." >> "$GITHUB_STEP_SUMMARY"
echo "detections=$total_infected" >> "$GITHUB_OUTPUT"
if [ "$FAIL_ON_DETECTION" = true ] && [ "$scan_errors" -ne 0 ]; then exit 1; fi
