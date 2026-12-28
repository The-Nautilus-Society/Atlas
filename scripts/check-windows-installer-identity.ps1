# Real upgrade test, intentionally restricted to a fresh disposable GitHub-hosted
# Windows runner. Never run against a user's computer or an existing install.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This installer fixture is for disposable GitHub-hosted Windows runners only.'
}
$package = Get-Content package.json -Raw | ConvertFrom-Json
$oldId = 'com.towerwatchman.atlas'
$newId = 'com.nautilussociety.atlas'
$guid = 'f959af4d-0d11-55fc-bf4d-c3e3a1b4f967'
$unwanted = 'f3e49a4a-3b1b-508c-8764-6598f8e80177'
if ($package.build.appId -ne $newId -or $package.build.nsis.guid -ne $guid) {
  throw 'Installer ID or legacy GUID does not match migration fixture.'
}
$installKey = "HKLM:\Software\$guid"
$uninstallKey = "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$newInstallKey = "HKLM:\Software\$unwanted"
$newUninstallKey = "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$unwanted"
foreach ($hive in @('HKLM:', 'HKCU:')) {
  foreach ($id in @($guid, $unwanted)) {
    if ((Test-Path "$hive\Software\$id") -or (Test-Path "$hive\Software\Microsoft\Windows\CurrentVersion\Uninstall\$id")) {
      throw 'Unexpected Atlas registration before fixture; do not touch pre-existing installations.'
    }
  }
}
if (Test-Path (Join-Path $env:ProgramFiles 'Atlas')) { throw 'Unexpected pre-existing Atlas directory.' }
if (Get-Process -Name Atlas -ErrorAction SilentlyContinue) { throw 'Unexpected running Atlas process.' }

$root = Join-Path $env:RUNNER_TEMP ("atlas-identity-" + [Guid]::NewGuid().ToString('N'))
$installed = Join-Path $root 'Installed'
$portable = Join-Path $root 'Portable'
New-Item -ItemType Directory -Path $root,$portable | Out-Null
$oldSetup = Join-Path $root 'Atlas-Setup-0.9.18-nightly.583.exe'
# Pin both the published immutable release asset and its verified SHA-256.
Invoke-WebRequest 'https://github.com/The-Nautilus-Society/Atlas/releases/download/v0.9.18-nightly.583/Atlas-Setup-0.9.18-nightly.583.exe' -OutFile $oldSetup
if ((Get-FileHash -Algorithm SHA256 $oldSetup).Hash.ToLowerInvariant() -ne '8ec0fb4107f31f3ddc0ff78aaf4691922ef790a38ea58c99ec9b6cd5328ecd9f') {
  throw 'Prior release installer digest mismatch.'
}
$candidates = @(Get-ChildItem release -File -Filter '*.exe')
if ($candidates.Count -ne 1) { throw 'Expected exactly one newly built setup EXE.' }
$newSetup = $candidates[0].FullName
$expectedExe = (Get-FileHash -Algorithm SHA256 'release/win-unpacked/Atlas.exe').Hash

function Invoke-Setup([string]$Setup, [string]$Target, [string]$Extra = '') {
  # NSIS /D is last and consumes the remaining unquoted path, including spaces.
  $process = Start-Process -FilePath $Setup -ArgumentList "/S $Extra /D=$Target" -PassThru -Wait
  return $process.ExitCode
}
function Assert-Registry([string]$ExpectedVersion) {
  $install = Get-ItemProperty $installKey
  $uninstall = Get-ItemProperty $uninstallKey
  if ($install.InstallLocation.TrimEnd('\') -ne $installed.TrimEnd('\')) { throw "Unexpected registered install path: $($install.InstallLocation)" }
  if ($uninstall.DisplayVersion -ne $ExpectedVersion) { throw "Unexpected registered version: $($uninstall.DisplayVersion)" }
  if ((Test-Path $newInstallKey) -or (Test-Path $newUninstallKey)) { throw 'New GUID created a side-by-side registration.' }
}
function Assert-Files([hashtable]$Files) {
  foreach ($file in $Files.Keys) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Content -LiteralPath $file -Raw) -ne $Files[$file]) {
      throw "Fixture sentinel lost or changed: $file"
    }
  }
}
function Assert-ShortcutId([string]$ExpectedId) {
  $roots = @([Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('CommonDesktopDirectory'))
  $shell = New-Object -ComObject Shell.Application
  foreach ($shortcutRoot in $roots) {
    $link = Join-Path $shortcutRoot 'Atlas.lnk'
    if (!(Test-Path -LiteralPath $link)) { throw "Expected existing Atlas shortcut: $link" }
    $item = $shell.Namespace($shortcutRoot).ParseName('Atlas.lnk')
    if ($item.ExtendedProperty('System.AppUserModel.ID') -ne $ExpectedId) {
      throw "Shortcut AUMID did not match at $link"
    }
  }
}

if ((Invoke-Setup $oldSetup $installed) -ne 0) { throw 'Previous installer failed.' }
Assert-Registry '0.9.18-nightly.583'
Assert-ShortcutId $oldId
$oldHash = (Get-FileHash -Algorithm SHA256 (Join-Path $installed 'Atlas.exe')).Hash
if ($oldHash -eq $expectedExe) { throw 'Old and candidate executable hashes unexpectedly match.' }
New-Item -ItemType Directory -Force -Path (Join-Path $installed 'data'),(Join-Path $installed 'launchers'),(Join-Path $portable 'data') | Out-Null
$sentinels = @{}
$sentinels[(Join-Path $installed 'data\identity-fixture.txt')] = 'Registered library untouched'
$sentinels[(Join-Path $installed 'launchers\identity-fixture.txt')] = 'Registered launchers untouched'
$sentinels[(Join-Path $portable 'data\identity-fixture.txt')] = 'Separate portable library untouched'
$sentinels[(Join-Path $portable 'portable.txt')] = 'Portable marker untouched'
$sentinels[(Join-Path $portable 'Atlas.exe')] = 'Separate portable executable untouched'
foreach ($file in $sentinels.Keys) { Set-Content -LiteralPath $file -Value $sentinels[$file] -NoNewline }

# #561/#567 must stay protected: even a requested /D portable path cannot
# authorize the registered uninstaller to remove a different installation.
if ((Invoke-Setup $newSetup $portable '--updated') -eq 0) { throw 'Unsafe automatic installer path was not blocked.' }
Assert-Registry '0.9.18-nightly.583'
Assert-Files $sentinels
if ((Get-FileHash -Algorithm SHA256 (Join-Path $installed 'Atlas.exe')).Hash -ne $oldHash) { throw 'Blocked update modified registered executable.' }

# Now exercise the authorized manual installed-app update at the exact existing
# path. The old GUID must locate the correct previous installation.
if ((Invoke-Setup $newSetup $installed) -ne 0) { throw 'Candidate manual installer upgrade failed.' }
Assert-Registry $package.version
Assert-Files $sentinels
Assert-ShortcutId $newId
if ((Get-FileHash -Algorithm SHA256 (Join-Path $installed 'Atlas.exe')).Hash -ne $expectedExe) { throw 'Installer failed to replace the old executable with the candidate.' }
if (Test-Path (Join-Path $env:ProgramFiles 'Atlas')) { throw 'Unexpected side-by-side Program Files installation.' }
Write-Host 'Verified existing registry keys, same-path manual upgrade, data/launcher retention, blocked cross-install update, and shortcut identity migration.'
