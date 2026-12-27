param([Parameter(Mandatory=$true)][string]$ArchivePath)
$ErrorActionPreference = 'Stop'
# The signer already authenticated the exact manifest bytes with the pinned key.
# Confirm the ZIP contains exactly those files without extracting any paths.
$manifest = Get-Content -LiteralPath "$ArchivePath.staged.json" -Raw | ConvertFrom-Json
$expected = [System.Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
$directories = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($file in $manifest.files) {
  $expected.Add($file.path, $file)
  $segments = $file.path.Split('/')
  for ($i = 1; $i -lt $segments.Count; $i++) {
    [void]$directories.Add(($segments[0..($i-1)] -join '/'))
  }
}
function Assert-ArchiveDigest {
  $digest = (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($digest -cne $manifest.archive.sha256 -or (Get-Item -LiteralPath $ArchivePath).Length -ne $manifest.archive.size) {
    throw 'Archive changed after signing.'
  }
}
Assert-ArchiveDigest
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $ArchivePath).Path)
$seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
try {
  foreach ($entry in $archive.Entries) {
    $name = $entry.FullName.Replace([char]92,[char]47)
    if (!$seen.Add($name.TrimEnd('/'))) { throw "Duplicate ZIP entry: $name" }
    if ($name.EndsWith('/')) {
      if (!$directories.Contains($name.TrimEnd('/'))) { throw "Unexpected ZIP directory: $name" }
      continue
    }
    if (!$expected.ContainsKey($name)) { throw "Unexpected ZIP entry: $name" }
    $file = $expected[$name]
    $stream = $entry.Open()
    try {
      $sha = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($entry.Length -ne $file.size -or $sha -cne $file.sha256) { throw "ZIP entry differs from signed inventory: $name" }
    } finally { $stream.Dispose() }
    [void]$expected.Remove($name)
  }
  if ($expected.Count -ne 0) { throw 'ZIP is missing signed runtime files.' }
} finally { $archive.Dispose() }
Assert-ArchiveDigest
Write-Host 'ZIP archive and every runtime file match the signed inventory.'
