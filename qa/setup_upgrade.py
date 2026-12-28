import hashlib, os, pathlib, urllib.request, zipfile, json
assert os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("RUNNER_ENVIRONMENT")=="github-hosted" and os.environ.get("RUNNER_OS")=="Windows"
root=pathlib.Path(os.environ["RUNNER_TEMP"])/"atlas-stable-upgrade-qa"
root.mkdir()
output=pathlib.Path(os.environ["GITHUB_WORKSPACE"])/"atlas-qa-evidence"
output.mkdir()
assets=[
("v0.9.18","Atlas-Setup-0.9.18.exe","011ae971fe55b56fad61afbc69bf4a11d45c6ef4d163336bc622f7bb4304d415"),
("v0.9.18-nightly.584","Atlas-Setup-0.9.18-nightly.584.exe","4ff89ce942d408e47e3271cc066c026baa3f3a6e04042ea9fd6c4b9e3da1358b"),
("v0.9.18-nightly.584","Atlas-0.9.18-nightly.584-windows-x64.zip","afc0ab2976daae4c2a9d25cc969cb9bd3ca7b9d0b92d3d22cc5d44fe74739707"),
("v0.9.18-nightly.584","Atlas-0.9.18-nightly.584-windows-x64.zip.staged.json","b795a7ddfa4de8baf45798d7d16e8120b22e5a890c1ea026b517534715554ff2"),
("v0.9.18-nightly.584","Atlas-0.9.18-nightly.584-windows-x64.zip.staged.sig","22740dcd616c28fd152734d77ca7c57201fbb89c05d3e6b43821769e20d45d6a")]
for tag,name,expected in assets:
    url=f"https://github.com/The-Nautilus-Society/Atlas/releases/download/{tag}/{name}"
    p=root/name
    with urllib.request.urlopen(urllib.request.Request(url,headers={"User-Agent":"Atlas QA"}),timeout=120) as res,p.open("wb") as out:
        while chunk:=res.read(1024*1024):out.write(chunk)
    with p.open("rb") as f: assert hashlib.file_digest(f,"sha256").hexdigest()==expected,name
    print("Verified exact SHA256",name,expected)
# Zip safely extracted only into the disposable runner. The Node test additionally
# verifies the actual signed manifest and members before any fixture update.
archive=root/assets[2][1]
manifest=json.loads((root/assets[3][1]).read_text())
assert manifest["version"]=="0.9.18-nightly.584"
dest=root/"verified-new-runtime"
dest.mkdir()
with zipfile.ZipFile(archive) as z:
    entries={entry.filename:entry for entry in z.infolist() if not entry.is_dir()}
    assert set(entries)=={entry["path"] for entry in manifest["files"]}
    for entry in manifest["files"]:
        p=(dest/entry["path"]).resolve()
        assert p.is_relative_to(dest.resolve())
        with z.open(entry["path"]) as f: assert hashlib.file_digest(f,"sha256").hexdigest()==entry["sha256"]
    z.extractall(dest)
with open(os.environ["GITHUB_ENV"],"a",encoding="utf8") as f:
    for key,value in {"ATLAS_UPGRADE_ROOT":root,"ATLAS_QA_OUTPUT":output,"NODE_PATH":pathlib.Path(os.environ["RUNNER_TEMP"])/"atlas-qa-driver"/"node_modules"}.items():f.write(f"{key}={value}\n")
