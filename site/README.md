# Atlas showcase · GitHub Pages

This is a static website; the app build is not required. Site source is on the trusted default branch (main). It is intentionally **not deployable until ten actual SFW native sample-library screenshots are reviewed and committed**, with the provenance manifest below. No fake UI images are included.

## Public build and releases

Run `node --test site/test-build.mjs` (Node 22). The tests use neutral synthetic release metadata and an ephemeral signing key. They do not fetch the internet or create fake application images.

For a real build, `GITHUB_TOKEN=<read-only token> node site/build.mjs /absolute/new/output-dir`. The output directory must not already exist. The builder fetches the official repository's paginated GitHub Release API, picks the greatest published official Stable and Nightly versions (correct prerelease state), checks exact tag commits and requires at least one complete platform per channel. Each platform's updater manifest marker must be uploaded last as in scripts/publish-os-release.js; all expected asset names must have uploaded state, size, SHA-256 digest, and exact GitHub release URL. Windows ZIP signing metadata is read (bounded, redirects constrained to allowed GitHub asset hosts), checked against reported asset digests, verified with the committed pinned Ed25519 key and matched to the archive digest/size. The site does not download or independently rehash large binaries. Incomplete platform links are omitted; if the only published channel/platform can't be verified, the build fails and the existing site is not replaced. No raw remote release body/HTML is rendered.

**Pages setup**: after review, add the site-only PR to the default branch alongside the actual reviewed screenshot manifest/assets. In repository Settings → Pages, set source GitHub Actions, protect the github-pages deployment environment so only trusted default branch runs can deploy. Trigger Atlas Showcase Pages manually from main to verify first deployment. Future successful official Atlas Release and Atlas Nightly Prerelease workflow completions rebuild automatically, including official manual release dispatches. Test-origin signing workflow runs have no matching published nightly run-number tag and are skipped. A release published manually outside the trusted workflows can be refreshed via manual dispatch. This avoids dependence on release.published events triggered via GITHUB_TOKEN; see [GitHub triggering workflows](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) and [Pages custom workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages). No PAT, backend credential, signing secret or third-party dependency required. Build job has read-only contents/pages; deploy job only write Pages and obtain OIDC identity. No release-run artifacts/code are checked out or trusted.

## Capture actual screenshots (required before publication)

Use the final verified official package in a separate disposable install. Reuse native packaged QA (qa/setup_browse_package.py, qa/seed_browse_fixture.py, qa/packaged-browse.cjs, Playwright screenshot helper) on Windows or Linux. Disable all real provider requests, sign-in, media and downloads. Seed a freshly initialized database containing only fictional SFW titles, neutral themed local art, example safe tags/creators, simulated state that comes from actual production UI, and no user's data. Use actual UI to capture native window; idle speed graph or actual measured controlled test transfer (label it if used), no invented history/global counts. Use the default theme and two clearly identified custom examples to demonstrate actual full-client theming. Do not alter app UI images with generated artwork. Fixture artwork can be original abstract/nature/cartographic sample media. Inspect each PNG, caption, visible path, metadata, privacy, and SFW compliance manually before adding.

Required PNGs:
- library.png — actual gallery hero, neutral banners/version/favorite indicators, search/nav visible
- detail.png — actual title details, mixed preview/related panels, title action controls
- recommendations.png — actual recommendation weights/preset and preview
- queues.png — actual queue menu or compact floating review
- home.png — actual Home dashboard, sample storage/activity and genuine idle/measured graph
- filters.png — actual Browse filters and matching sample cards
- downloads.png — actual Downloads view with an idle graph and illustrative non-active queue records
- theme-midnight.png and theme-paper.png — genuine full-library views with original custom sample themes, not shipped presets
- theme.png — actual theme editor and Play/Update presets

Use exact official release archive package digest and tag commit as evidence. Create site/screenshots/manifest.json containing:
```json
{
  "version": "<published official version, without v>",
  "commit": "<40-character verified tag commit>",
  "platform": "windows-x64",
  "packageAsset": "<exact published Windows portable ZIP or Linux AppImage asset name>",
  "packageSha256": "<64-character SHA-256 from verified published asset>",
  "capturedAt": "<ISO UTC capture time>",
  "sampleData": true,
  "sfwReviewed": true,
  "screenshots": [
    {"id":"library","file":"library.png","sha256":"<digest>","width":1440,"height":900,"alt":"Actual Atlas gallery of fictional sample games","caption":"Browse and filter your library"}
  ]
}
```
Include all ten required screenshot entries; PNGs must match dimensions (1000×700 minimum, 3840×2160 maximum), SHA and name, be ≤10 MiB each, no symlinks. The builder verifies provenance against release tag and package asset digest, screenshot file format/header and digest; a human must verify SFW and genuine native UI, not merely supply a manifest flag. Screenshot assets are static, version-labelled and need not be regenerated by every release, but refresh after meaningful UI changes and pair with correct caption. No raw fixture DB/logs/user media or private reference HTML in the repo. A site without reviewed screenshots may be built in the test-only offline preview mode but cannot publish through the Pages workflow.

## Feature claims and stats

The scaffold references official Nightly 619 source claims; Stable availability may differ. Before first final release publication, update feature wording against the actual published release notes, including later creator/tag/asset/extension work only when verified. No unsupported platforms, performance claims, adult images, direct game-file links or claims to host content. AtlasDB endpoint /api/updates is a package list, not documented global aggregate stats. No verified public aggregate-only endpoint was available in the inspected client source; the scaffold omits a global counter. If backend admin documents an anonymous aggregate-only endpoint later, use a bounded allowlisted static build-time fetch with integer fields, exact unique-title semantics and timestamp, not title records/images/credentials. Fail closed or omit stale/unavailable counters.
