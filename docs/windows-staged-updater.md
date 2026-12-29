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
