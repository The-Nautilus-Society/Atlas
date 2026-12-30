# Windows staged update foundation (#561, #567)

**Signed staged updates for writable Windows installations.** The legacy NSIS
in-app update path remains refused, including auto-install-on-quit. Older
clients need the one-time ZIP bridge in the README. A protected installation
must migrate to a writable user-owned folder or continue manual updates.
Linux retains its existing updater. Publication of the enabled candidate is
conditional on the packaged native Windows gate.

The existing NSIS `/D=` switch is **not** an isolation guarantee. Electron
Builder resolves the previous uninstaller separately through HKLM/HKCU and
can call it for a different registered installation. The new installer
refuses `--updated` during `customInit`, before the install section calls
the old uninstaller. This is also necessary for old clients updating to the
first safe bridge. It does not make already released installers safe, or
make a manual NSIS install into a second directory safe.

Do not use NSIS to migrate a portable copy on a machine with an existing
Atlas installation in a different directory. A verified unpacked portable
release/migration procedure must be available before distributing a bridge.
No elevation of the normal app or broadening program directory ACLs.

## Tested local foundation

`electron/update/stagedWindowsUpdate.js` operates on an **already extracted**
runtime payload and signed manifests for the current and next releases.
Each manifest is an exact-byte UTF-8 JSON document accompanied by a raw
64-byte Ed25519 signature:

```json
{
  "schema": 1,
  "product": "Atlas",
  "platform": "win32",
  "arch": "x64",
  "version": "0.9.18-nightly.581",
  "channel": "nightly",
  "files": [
    {"path": "Atlas.exe", "size": 123, "sha256": "<64 hex characters>"},
    {"path": "resources/app.asar", "size": 456, "sha256": "<64 hex characters>"}
  ]
}
```

The real signed file list must contain the entire runtime, not merely those
two required entries. Unlike a mutable unsigned checksum manifest, this
format authenticates selected release metadata, file paths and hashes.
The caller must supply the independently provisioned trusted release public
key and exact expected channel/version. The module does not fetch a key from
the same release as the manifest and ships no private or placeholder key.
Tests use ephemeral keys and disposable fixtures only.

Preparation verifies both manifests, checks the existing managed files and
refuses collisions with any previously untracked file. It copies verified
files into a unique workspace inside the exact writable installation. It
never replaces data, game folders, launchers, the portable marker, or the
registered uninstaller. The old file list determines what can be moved;
unknown files are neither overwritten nor recursively removed. Workspaces
cannot be applied to a different installation.

Activation requires the trusted caller's explicit cold-maintenance and
verified-library-backup assertions to succeed before changing program files.
These are hooks for the real updater/backup lifecycle, not evidence that the
app has already been stopped. The rollback set stays in the workspace, and
the started/completed markers distinguish interrupted activation from staging.
On rename failure, restoration checks signed hashes before undoing changes;
if any content is unfamiliar it stops and retains available rollback files.
The caller must persist both signed manifests, exact installation identity
and expected release metadata independently for restart recovery; these
must not be trusted from a mutable renderer or workspace journal.

## Safety scope and remaining work

- Signed downloads verify the exact archive before bounded extraction, and
  verify the complete runtime inventory, version, channel and installation.
  Activation closes the running app, verifies a private cold library backup,
  and uses a separate copy of the authenticated local runtime as the helper.
- The packaged Windows gate tests both channels, separate installations,
  actual restart/health acknowledgment, bad-version rollback and interrupted
  rename recovery. It does not prove resilience to arbitrary concurrent
  same-user filesystem attacks, every disk-full condition or sudden power loss.
- Protected directories are explicitly excluded from automatic activation
  until a separately trusted, narrowly scoped privileged helper is available.
  Never run the whole application elevated or broaden directory ACLs.
- A failed cold probe restores the previous signed runtime before normal
  database startup. If normal startup fails after data migration, retry the
  new runtime or restore the verified backup manually; do not blindly revert
  runtime against changed data. Only older successfully acknowledged
  workspaces may be pruned; leave interrupted/unknown workspaces intact.

## Atlas-only Windows release signing

The required Nightly signing step (and the separate Stable release workflow) publishes the normal manual ZIP and SHA-256,
plus two **distinct authenticated update assets**: the ZIP's
`.staged.json` and `.staged.sig`. The signed manifest schema 2 contains the
same full file inventory as above, and an `archive` object with the exact
versioned ZIP name, byte size, and SHA-256. Signature verification authenticates
the exact manifest bytes before any ZIP contents are listed or extracted.
The package signer rechecks its own signature and archive hash; Windows CI
also compares every ZIP entry against the complete signed runtime inventory.
Publication verifies the archive/signature again with the pinned public key
and checks uploaded asset digests before uploading the platform manifest.

Only an Atlas maintainer should provision the dedicated signing key. Never use
the Argonaut signing key. On a trusted local computer, with the private key
stored **outside the repository** in a restricted local directory, use:

```sh
openssl genpkey -algorithm Ed25519 -out /secure/location/atlas-windows-private.pem
openssl pkey -in /secure/location/atlas-windows-private.pem -pubout -out build/atlas-windows-update-public.pem
```

Review and commit **only** `build/atlas-windows-update-public.pem` to Atlas.
It is also included in the packaged application as a trusted public key.
In Atlas repository Settings → Environments, use the
`atlas-windows-signing` environment restricted to the `nightly` branch.
Create the environment secret `ATLAS_WINDOWS_SIGNING_PRIVATE_KEY` containing
the complete private PEM; do not keep a duplicate repository-wide secret.
Never paste it into chat, logs, issues, commits, or release assets. Store an
offline backup and limit access to maintainers who can publish releases.
Review the pin and branch/workflow protection before enabling signing.
For a future approved Stable release, create a **separate** protected repository
environment `atlas-windows-stable-signing`, restricted to the `main` branch
and requiring release approval where supported. Provision the same Atlas-only
private key from its trusted offline copy as the environment secret
`ATLAS_WINDOWS_SIGNING_PRIVATE_KEY`, matching the existing packaged public pin.
Do not weaken the Nightly environment or create a repo-wide secret; do not
copy, expose, or print key material. The signer only receives the secret at the
signing step. Channel-bound signatures (`stable` vs `nightly`) are checked.

Stable uses the shared manual ZIP builder and platform publisher: the signed
Windows archive, SHA-256, `.staged.json` and `.staged.sig` must be verified and
uploaded before `latest.yml`; Linux can independently publish `latest-linux.yml`
without access to the signing environment. Strict scan mode gates both platforms.
Before promoting Stable, deliberately bump the package and lockfile version to
a new stable version. Existing `v0.9.18` cannot be reused for a different commit;
the workflow refuses old tags rather than moving them. The workflow correction
is not authorization to promote Stable. The older installed-app manual ZIP
bridge remains necessary; never run NSIS for a portable copy.

Windows signing is required in both channels, not an opt-in variable. Missing/mismatched
keys, invalid archive content, or invalid signed asset pairs fail Windows
publication. The older unsigned bridge releases are not authenticated updater
payloads.
Linux packages are unchanged. Existing published releases are immutable;
enable signing for a new release, not a rerun that would replace old assets.

No key is supplied by the same release that it authenticates. The source
tree pins the separately provisioned public key; no private key is shipped. Production activation requires the packaged native gate to pass. Schema 1 remains supported by the
local transaction fixtures, but is explicitly rejected for archive
authentication. Native signing/ZIP verification and CI must be validated
on a real Windows runner before relying on the new signed assets.

## Candidate implementation and package gate (#567)

The writable-installation candidate is enabled in source and must pass the native
Windows package gate before publication. Signed ZIP downloads use the exact current and selected
release, with an independent channel baseline; the archive and every extracted
file are authenticated before staging. Activation uses an independent copy of
the verified old runtime in Electron Node mode after a cold database backup;
its target must advertise signed `activationProtocol: 1`. A cold, hidden
Electron/SQLite/Chromium probe validates the new executable before any normal
library boot. On probe failure the signed previous runtime is restored without
starting database migrations. Old files and the verified database backup are
retained. A protected installation still fails safely rather than elevating
whole Atlas or changing its ACLs.

The disposable Windows package workflow covers four channel paths, both
installations, normal library startup, failed-probe rollback and interrupted
rename recovery. Local tests additionally cover authenticated manifest caching,
transition policy and conservative cleanup. Actual protected-directory
activation remains deferred.


## One-off Windows test builds: verified return to Stable/Nightly

A feature-branch artifact is not a release. The Windows QA workflow stamps
`MAJOR.MINOR.PATCH-test.RUN_ID.RUN_ATTEMPT` and remains unsigned, read-only
and artifact-only. The test version is never recorded as a Stable or Nightly
baseline. Both official channels can offer the most recently installed
release again, but cannot select a version below that channel's last installed
version. There is no test update feed, release tag, or remote test inventory.

A **maintainer-reviewed signed test-origin bundle** is needed for an automatic
return. It carries the exact test runtime's schema-2 signed inventory in the
local portable data folder. Unsigned artifacts, a missing/invalid manifest, or
an edited runtime still need a manual ZIP update. The target must itself be
an official signed release with signed `testOriginProtocol: 1` and
`activationProtocol: 1`. Older official builds cannot complete a new origin's
cold request/rollback protocol, so the app refuses those targets before
downloading or replacing any runtime. Release a compatible Nightly first,
then a compatible Stable through the ordinary stable review; test-origin
builds must contain this protocol too. Do not change old tags or signatures.

### Maintainer-only preparation (no branch secrets)

Do not copy the Atlas production signing key into a feature-branch workflow,
or grant an arbitrary test workflow access to release environments. A signed
test origin is trusted executable code: require a review of the exact SHA,
successful QA on that workflow run, immutable artifact ID/digest, and explicit
maintainer authorization, even though a test origin is never a feed target.
A signed test-origin manifest cannot be used as an official next manifest.
The key is the existing Atlas release key, not a new branch-specific pin.

Initially sign only on an isolated trusted signing computer using a reviewed
checkout of this protocol and its trusted dependencies. Treat the downloaded
candidate artifact only as data: never execute the test package, its scripts,
or run dependency installation from it on the signer. Verify the selected
artifact digest against the approved run and extract to a fresh disposable
staging directory (no user files or existing Atlas installation). Keep the
candidate away from private keys; use the trusted copy of the already-reviewed
signer. The checked-in Windows signing script has an explicit
`--test-origin` option and checks that ASAR package version and existing
public pin exactly match the trusted inputs. Use the same archive verification
and malware/QA gates as ordinary releases.

On the trusted Windows computer, with the reviewed candidate runtime extracted
and its **empty** `portable.txt` marker separated (not deleting a marker in a
real installed client), and an archive path in a fresh output directory:

```powershell
# $runtime = canonical disposable extracted runtime path, no portable.txt/data
# $version = exact reviewed build version, e.g. 0.9.21-test.12345678.1
# $out = new empty output directory; private key remains outside repository
$zip = Join-Path $out "Atlas-$version-windows-x64.zip"
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($runtime, $zip)
# Provision ATLAS_WINDOWS_SIGNING_PRIVATE_KEY only on the trusted signer.
try {
  node scripts/sign-windows-update.js $runtime $zip $version test --test-origin
  if ($LASTEXITCODE -ne 0) { throw 'Test origin signing failed' }
} finally { Remove-Item Env:ATLAS_WINDOWS_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue }
& scripts/verify-windows-update-zip.ps1 -ArchivePath $zip
# Compose a DIFFERENT delivery archive after successfully verifying the runtime.
New-Item -ItemType Directory -Path (Join-Path $runtime 'data') | Out-Null
Copy-Item -LiteralPath "$zip.staged.json" -Destination (Join-Path $runtime "data/.atlas-runtime-$version.json")
Copy-Item -LiteralPath "$zip.staged.sig" -Destination (Join-Path $runtime "data/.atlas-runtime-$version.sig")
New-Item -ItemType File -Path (Join-Path $runtime 'portable.txt') | Out-Null
$bundle = Join-Path $out "Atlas-$version-signed-test-origin.zip"
[System.IO.Compression.ZipFile]::CreateFromDirectory($runtime, $bundle)
Get-FileHash -Algorithm SHA256 -LiteralPath $bundle
```

The delivery bundle is a portable test artifact, not the signed official
archive; no user database is included. Extract into a new writable test
installation. This verifies the runtime transition, not whether an experimental schema migration can be read by an older official version. Use a disposable library or a separately verified backup when testing schema changes. Use only this signed bundle, never an unsigned copy with an
invented inventory. The application verifies all signed old runtime bytes
again during staging, then uses its ordinary verified cold backup, restart,
probe, health acknowledgement, rollback and conservative cleanup. The
current test inventory and authenticated rollback are retained exactly as
ordinary versions are. Test artifacts remain off the official release feed.

### Optional hosted maintainer signing (disabled by default)

The existing Nightly workflow has a separate manual dispatch mode,
`sign-test-origin`, with no release publishing or tag-writing permissions.
It accepts only a fresh dispatch by CuddleBear92 on the exact Nightly ref.
The normal build and publication jobs are excluded. The independent
unprivileged validation job confirms the immutable QA artifact and strictly
scans its extracted runtime. The signing job uses the same existing
Nightly-only `atlas-windows-signing` environment, independently verifies
the same digest again, and exposes the existing secret only to the trusted
signing step. No candidate checkout, code execution or dependency
installation occurs; no runtime or artifact is uploaded to a release.

**Before enabling:** verify the environment's exact Nightly branch policy and
that only trusted maintainers can modify the signing workflow/code on that
ref. If other contributors can push signing code, require independent
environment approval or protect that ref before enabling; deletion and
non-fast-forward protection alone do not establish review. An owner-only
dispatch cannot compensate for an untrusted mutable signer. This workflow is
disabled until a repository administrator deliberately sets
`ATLAS_TEST_ORIGIN_SIGNING_ENABLED=true` after that review. Do not broaden
the signing environment to feature branches, or add a repository-level key.

From a one-off feature branch containing the protocol, run the existing
disposable packaged QA workflow, wait for the exact successful Windows
artifact and review the changes/QA. The Windows artifact name is
`atlas-browse-test-win-<head SHA>`. Find the immutable artifact ID and
`sha256:...` digest in its GitHub Actions API metadata. From the trusted
Nightly branch, dispatch once with the reviewed values:

```sh
gh workflow run nightly.yml --ref nightly \
  -f operation=sign-test-origin \
  -f test_artifact_id=APPROVED_ARTIFACT_ID \
  -f test_run_id=APPROVED_QA_RUN_ID \
  -f test_run_attempt=APPROVED_RUN_ATTEMPT \
  -f test_head_sha=REVIEWED_40_CHARACTER_SHA \
  -f test_artifact_digest=sha256:REVIEWED_64_CHARACTER_DIGEST \
  -f test_branch=REVIEWED_FEATURE_BRANCH
```

The returned `atlas-signed-test-origin-<artifact ID>` Actions artifact contains
only the signed portable bundle and its digest; extract the bundle manually
into a new writable test location. No release is published. Do not re-run a
signing attempt: review the exact approved inputs and dispatch anew.
ClamAV refresh/scan failure, expired artifacts, wrong run/attempt/digest,
missing secrets and unsupported older official targets all fail closed.
No hosted signer enablement or signing key provisioning is performed by this
source change. Native hosted validation with disposable keys and test
artifacts is required before enabling production signing.
