"""Archive a real --dir build before making a separate disposable test copy."""
import json
import os
import pathlib
import shutil
import sys
import tarfile
import zipfile

repo = pathlib.Path(os.environ["GITHUB_WORKSPACE"]).resolve()
root = pathlib.Path(os.environ["RUNNER_TEMP"]) / "atlas-browse-disposable-qa"
root.mkdir()
package_dir = repo / "release" / ("win-unpacked" if sys.platform == "win32" else "linux-unpacked")
assert package_dir.is_dir() and not (package_dir / "data").exists()
exe_name = "Atlas.exe" if sys.platform == "win32" else "atlas"
assert (package_dir / exe_name).is_file()
(package_dir / "portable.txt").write_text("", encoding="utf-8")
version = json.loads((repo / "package.json").read_text(encoding="utf-8"))["version"]
sha = os.environ["GITHUB_SHA"]
artifacts = repo / "atlas-browse-test-artifact"
artifacts.mkdir()
label = f"Atlas-{version}-browse-test-{sha[:12]}-{'windows' if sys.platform == 'win32' else 'linux'}-x64"
if sys.platform == "win32":
    with zipfile.ZipFile(artifacts / f"{label}.zip", "w", zipfile.ZIP_DEFLATED) as archive:
        for file in sorted(package_dir.rglob("*")):
            if file.is_file():
                archive.write(file, file.relative_to(package_dir))
else:
    with tarfile.open(artifacts / f"{label}.tar.gz", "w:gz") as archive:
        archive.add(package_dir, arcname=label)
(artifacts / "README.txt").write_text(
    f"Unsigned test-only portable build {version} / {sha}. Not a release or updater package. "
    "Extract to a NEW folder; never replace an existing Atlas installation. "
    "Contains no QA database or account data.\n"
    "Before first launch, create data/config.ini inside the extracted portable folder "
    "containing these lines: \n[Interface]\ncheckForAppUpdatesOnStartup=false\n"
    "Do not check for updates manually or use Download/Install; never run Setup or "
    "an in-app update over a real Atlas installation. Keep this test copy separate.\n",
    encoding="utf-8")
dest = root / "application"
shutil.copytree(package_dir, dest, symlinks=True)
output = repo / "atlas-browse-qa-evidence"
output.mkdir()
with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as env:
    for key, value in {
        "ATLAS_QA_ROOT": root, "ATLAS_QA_EXE": dest / exe_name,
        "ATLAS_QA_OUTPUT": output, "ATLAS_QA_VERSION": version,
        "NODE_PATH": pathlib.Path(os.environ["RUNNER_TEMP"]) / "atlas-qa-driver" / "node_modules",
    }.items():
        env.write(f"{key}={value}\n")
