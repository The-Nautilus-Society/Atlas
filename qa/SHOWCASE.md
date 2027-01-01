# Native SFW showcase capture (#647)

**Capture only after the final feature release is verified.** This adds no application build workflow, no automatic posting, no real account access and no site deployment. It reuses the existing portable QA driver with a separate capture-only mode. The current capture path uses the official signed Windows x64 ZIP (not an unsigned test build, installer, proposed PR, or user's installation).

## Prepare the exact official published release

On a disposable Windows QA runner or isolated VM, use the trusted reviewed QA source, Node 22, Python 3, and the existing Playwright controller (install separately if needed, as the normal QA workflow does). Use a fresh parent directory, not any actual Atlas install. The following PowerShell commands are a template; replace the placeholder tag with the verified final release tag.

```powershell
$tag = 'v<VERIFIED-FINAL-VERSION>'
$version = $tag.Substring(1)
$parent = Join-Path $env:TEMP ('atlas-showcase-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory $parent | Out-Null
$repo = 'The-Nautilus-Society/Atlas'
$zip = "Atlas-$version-windows-x64.zip"
gh release download $tag --repo $repo --pattern $zip --pattern "$zip.staged.json" --pattern "$zip.staged.sig" --dir $parent
gh api "repos/$repo/releases/tags/$tag" | Set-Content -Encoding utf8 (Join-Path $parent 'release.json')
gh api "repos/$repo/git/ref/tags/$tag" | Set-Content -Encoding utf8 (Join-Path $parent 'tag.json')
node qa/prepare-showcase-package.cjs (Join-Path $parent $zip) (Join-Path $parent 'release.json') (Join-Path $parent 'tag.json') $parent
$vars = Get-Content -Raw (Join-Path $parent 'showcase-env.json') | ConvertFrom-Json
$vars.PSObject.Properties | ForEach-Object { [Environment]::SetEnvironmentVariable($_.Name, $_.Value, 'Process') }
# If the existing disposable QA controller is not already available:
npm install --no-save --prefix (Join-Path $parent 'qa-driver') playwright@1.62.1
$env:NODE_PATH = Join-Path $parent 'qa-driver/node_modules'
$env:ATLAS_QA_FONT_CACHE = Join-Path $parent 'showcase-icons'
node qa/showcase-fonts.cjs $env:ATLAS_QA_FONT_CACHE
node qa/packaged-browse.cjs
```

The preparation validates published official tag metadata and exact lightweight commit ref, checked GitHub asset names/URLs/digests, current pinned Ed25519 release signature, signed ZIP archive hash/size, per-file inventory, and extracted bytes. It refuses any existing QA destination and does not run Setup. Release metadata/ref JSON must come directly from the official GitHub API; Pages later independently re-verifies this provenance. Separate captured package and controller artifacts are not site assets.

The driver cold-starts the actual verified packaged application with isolated home/config and no credentials, blocked renderer HTTP(S) and non-routable proxy environment, checks the actual app version, closes it, then seeds the application's newly created empty SQLite schema. The fixture generates original geometric scenic art with Python stdlib, 24 fictional sample titles, 12 actual local paths with tiny harmless existence/data files (never executed), favorite and rating examples and file-backed previews. This data is visibly marked Sample. No real provider rows, third-party title content, actual games or user DB are loaded. For capture, use a runner with network egress disabled after package/controller downloads as an additional independent precaution. Do not play sample files, resolve links, or start downloads.

## Ten native viewpoints

The same Playwright driver navigates existing native UI controls and waits for actual artwork/regions to render before capturing, not drawing or compositing UI. The library/detail/queues use a wider native window; Home uses additional vertical room for incoming titles. Settings retain 1440×1000. Recorded PNG dimensions are checked. The real application opens with icons and labels and the existing Clean Art banner preset, only in the disposable fixture. The startup progress overlay is allowed to clear naturally. The Home graph stays idle at 0 B/s; no artificial history or speed samples. Queues screenshot shows the real menu without contacting any provider.

- library.png: sample library gallery
- detail.png: Northbound sample title, original scenic images and preview grid
- queues.png: real Queues menu on the title detail
- home.png: real dashboard and incoming sample recommendations
- recommendations.png: actual weight/preset controls and live sample recommendation preview
- filters.png: include/exclude tags and Browse gallery
- downloads.png: idle graph and illustrative paused/waiting/canceled queue; no transfers
- theme-midnight.png and theme-paper.png: actual library with two original example theme files applied through Appearance, not factory presets
- theme.png: actual Play/Update theme editor and motion presets

Any startup/renderer/viewpoint failure is a failed capture, not evidence. Inspect results.json and renderer-errors.txt, correct fixture/UI interaction if needed, and rerun on a fresh disposable copy. Screenshots may vary with final UI or DPI; don't certify an incomplete capture. No image should show credentials, sensitive paths or real title content.

## Review and manifest

The output directory is `ATLAS_QA_OUTPUT`. The driver writes ten PNGs and `manifest.unreviewed.json` containing exact release version, tag commit, archive name/SHA-256, platform, capture UTC time, actual PNG sizes and digests, shot IDs, neutral alt text/captions, sampleData=true and **sfwReviewed=false**. Human review of every final PNG and actual UI provenance is required; do not infer it from test success. Check SFW, readability, image metadata and no private info, verify screenshots match final UI and captured version, only then copy the ten images to site/screenshots and copy the manifest as manifest.json with sfwReviewed=true. Do not copy package, fixture database, raw reference HTML, logs, temp files or failure captures. The site builder independently checks screenshot hashes/dimensions and exact public release package/tag, rejecting unreviewed/missing captures. The initial ten-image showcase was captured from the verified Windows package and reviewed by CuddleBear on January 1, 2027. The reviewed manifest records the approval; future refreshes require another review.

Offline checks: `python qa/test_showcase_zip.py`, `node --check qa/prepare-showcase-package.cjs`, `node --check qa/capture_showcase.cjs`, `node --check qa/packaged-browse.cjs`.

## GitHub-hosted Windows capture (temporary branch task)

After the **final actual feature release** is published and verified, put this capture-only workflow and the trusted fixture/driver on the isolated branch `dot/atlas-pages-showcase`, based on the intended site PR source. Replace both placeholders in `qa/showcase-target.json` with the exact official published tag (including v) and its independently verified 40-character commit. Push that branch/target only after the release is verified. The branch push triggers Windows capture without building or signing another application, or publishing a release or site. Other branches, including main/nightly, cannot trigger this workflow. The job uses only a read-only automatic GitHub token, confined to the official metadata/download step; no personal token, signing credentials or provider accounts. The published lightweight tag must equal the selected commit before any package download. The existing signed package verifier must pass before launching the app. A hosted-runner application-specific outbound firewall rule adds independent safety alongside the driver's dead proxy and renderer route block. Before launch an independent runner downloads only the exact public, version-pinned Font Awesome stylesheet and fonts already referenced by the packaged UI, verifies each pinned SHA-256, and makes the stylesheet available from local bytes in its original document order with embedded font sources. The app stays fully blocked from network access; neither the signed package nor its UI CSS is rewritten. The manifest records the icon asset digests.

Download the `atlas-showcase-unreviewed-<capture source commit>` artifact only from the successful exact branch run. It contains ten native images, unreviewed manifest and test results; the package and database are not uploaded. Review each PNG and exact release provenance according to the preceding checklist. Successful capture is not approval. Copy only the reviewed images and manifest into the site, changing the flag only after review. If capture fails, inspect the run output; fix the fixture/driver, reset to a fresh runner, and rerun the same exact verified target. No public deployment can occur from this capture workflow. Remove the temporary capture-only workflow and target file from the final site PR after the reviewed assets are obtained; keep the reusable fixture/driver and the actual Pages workflow. Future screenshot refreshes may use the local signed-package instructions above.
