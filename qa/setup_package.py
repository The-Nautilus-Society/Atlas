import hashlib, os, pathlib, subprocess, sys, urllib.request, zipfile
root = pathlib.Path(os.environ["RUNNER_TEMP"]) / "atlas-disposable-qa"
root.mkdir()
output = pathlib.Path(os.environ["GITHUB_WORKSPACE"]) / "atlas-qa-evidence"
output.mkdir()
version = "0.9.18-nightly.583"
if sys.platform == "win32":
    name = f"Atlas-{version}-windows-x64.zip"
    expected = "d64d53e1d46a461974e9fb3bcfaf6e9d2e2a9c8f8a90be260ee1dcb3b1b70876"
else:
    name = f"atlas_{version}_amd64.deb"
    expected = "bff9a2152c9783e4cc24b0be32e06f40f16c198b68f641eb67d2ed18f6546cb9"
url = f"https://github.com/The-Nautilus-Society/Atlas/releases/download/v{version}/{name}"
package = root / name
with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent":"Atlas release QA"}), timeout=120) as response, package.open("wb") as stream:
    while chunk := response.read(1024*1024):
        stream.write(chunk)
with package.open("rb") as stream:
    assert hashlib.file_digest(stream, "sha256").hexdigest() == expected, "release digest mismatch"
dest = root / "extracted"
dest.mkdir()
if sys.platform == "win32":
    with zipfile.ZipFile(package) as z:
        for entry in z.infolist():
            p=(dest/entry.filename).resolve()
            assert p.is_relative_to(dest.resolve()), "unsafe zip entry"
        z.extractall(dest)
    matches = list(dest.rglob("Atlas.exe"))
    assert len(matches) == 1, matches
    exe = matches[0]
else:
    subprocess.run(["dpkg-deb","-x",str(package),str(dest)],check=True)
    exe = dest / "opt" / "Atlas" / "atlas"
assert exe.is_file()
with zipfile.ZipFile(root/"fixture.zip","w",compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr("README.txt","Synthetic Atlas QA archive. No executable or external content.")
with open(os.environ["GITHUB_ENV"],"a",encoding="utf8") as env:
    for k,v in {"ATLAS_QA_ROOT":root,"ATLAS_QA_EXE":exe,"ATLAS_QA_OUTPUT":output,"ATLAS_QA_VERSION":version,"NODE_PATH":pathlib.Path(os.environ["RUNNER_TEMP"])/"atlas-qa-driver"/"node_modules"}.items():
        env.write(f"{k}={v}\n")
print("Verified package", name, expected)
