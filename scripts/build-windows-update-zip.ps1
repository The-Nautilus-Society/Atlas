# Shared package-only manual ZIP for Stable and Nightly. It does not sign or publish.
$ErrorActionPreference = 'Stop'
$version = node -p "require('./package.json').version"
if ($LASTEXITCODE -ne 0 -or $version -cnotmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-nightly\.[0-9]+)?$') { throw 'Invalid Atlas package version.' }
$source = (Resolve-Path 'release/win-unpacked').Path
$zip = Join-Path (Resolve-Path 'release').Path "Atlas-$version-windows-x64.zip"
if (Test-Path $zip) { throw "Unexpected existing package: $zip" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($source, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
$archive = [System.IO.Compression.ZipFile]::OpenRead($zip)
try {
  $names = @($archive.Entries | ForEach-Object { $_.FullName.Replace([char]92, [char]47) })
  if ($names -notcontains 'Atlas.exe' -or $names -notcontains 'resources/app.asar') {
    throw 'Manual update ZIP is missing the application files.'
  }
  if ($names | Where-Object { $_ -match '^(data|launchers)(/|$)' -or $_ -eq 'portable.txt' }) {
    throw 'Manual update ZIP unexpectedly contains user-owned files.'
  }
} finally { $archive.Dispose() }
$digest = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
"$digest  $(Split-Path -Leaf $zip)" | Set-Content -Path "$zip.sha256" -Encoding ascii
