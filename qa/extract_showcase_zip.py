"""Extract only the signed runtime inventory verified by prepare-showcase-package.
The original exact release ZIP is never modified, and no existing directory is
overwritten. This is the offline capture path, not a new updater.
"""
import hashlib
import json
import pathlib
import stat
import sys
import zipfile

archive, inventory, expected_digest, root = sys.argv[1:]
root = pathlib.Path(root).resolve()
assert root.name == "atlas-browse-disposable-qa"
manifest_bytes = pathlib.Path(inventory).read_bytes()
assert hashlib.sha256(manifest_bytes).hexdigest() == expected_digest
manifest = json.loads(manifest_bytes)
expected = {entry["path"]: entry for entry in manifest["files"]}
assert len(expected) == len(manifest["files"])
dirs = {"/".join(name.split("/")[:i]) for name in expected for i in range(1,len(name.split("/")))}
app = root / "application"
app.mkdir()
seen = set()
with zipfile.ZipFile(archive) as zip:
    for entry in zip.infolist():
        name = entry.filename.replace("\\","/")
        directory = entry.is_dir()
        key = name.rstrip("/") if directory else name
        normalized = key.casefold()
        assert normalized not in seen and not entry.flag_bits & 1
        seen.add(normalized)
        mode = (entry.external_attr >> 16) & 0o170000
        assert mode in (0, stat.S_IFDIR if directory else stat.S_IFREG)
        assert not entry.external_attr & 0x400  # Windows reparse point
        parts = key.split("/")
        assert all(p and p not in (".","..") and ":" not in p for p in parts)
        if directory:
            assert key in dirs and entry.file_size == 0
            continue
        meta = expected.pop(key)
        assert entry.file_size == meta["size"]
        destination = app.joinpath(*parts)
        destination.parent.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256()
        size = 0
        with zip.open(entry) as source, destination.open("xb") as target:
            while chunk := source.read(1024*1024):
                size += len(chunk)
                assert size <= meta["size"]
                digest.update(chunk)
                target.write(chunk)
        assert size == meta["size"] and digest.hexdigest() == meta["sha256"]
assert not expected, "Missing signed runtime files"
assert (app/"Atlas.exe").is_file() and (app/"resources"/"app.asar").is_file()
assert not (app/"data").exists()
