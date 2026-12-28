import hashlib, os, pathlib, subprocess, sys, urllib.request, zipfile
root = pathlib.Path(os.environ["RUNNER_TEMP"]) / "atlas-disposable-qa"
root.mkdir()
output = pathlib.Path(os.environ["GITHUB_WORKSPACE"]) / "atlas-qa-evidence"
output.mkdir()
version = "0.9.18-nightly.584"
if sys.platform == "win32":
    name = f"Atlas-{version}-windows-x64.zip"
    expected = "afc0ab2976daae4c2a9d25cc969cb9bd3ca7b9d0b92d3d22cc5d44fe74739707"
else:
    name = f"atlas_{version}_amd64.deb"
    expected = "466d29a1ac93bc2142af695e849c5003c35818204c9204f4f7d58b7a4e691ed1"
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
# Create a harmless executable that writes a marker to its own fixture folder.
if sys.platform == "win32":
    fixture = root / "QA Launcher.exe"
    code = 'using System; using System.IO; public class Program { public static void Main() { File.WriteAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"qa-launched.txt"),"Atlas QA launch OK"); } }'
    command = "$ErrorActionPreference='Stop'; Add-Type -TypeDefinition '" + code + "' -Language CSharp -OutputAssembly '" + str(fixture).replace("'", "''") + "' -OutputType ConsoleApplication"
    subprocess.run(["powershell.exe","-NoProfile","-Command",command],check=True)
else:
    fixture = root / "QA Launcher.sh"
    fixture.write_text('#!/bin/sh\ncd -- "$(dirname -- "$0")"\nprintf "Atlas QA launch OK" > qa-launched.txt\n')
    fixture.chmod(0o755)
assert fixture.is_file()
with zipfile.ZipFile(root/"fixture-game.zip","w",compression=zipfile.ZIP_DEFLATED) as z:
    z.write(fixture,"QA Game/"+fixture.name)
    z.writestr("__MACOSX/._"+fixture.name,"synthetic AppleDouble placeholder")
with open(os.environ["GITHUB_ENV"],"a",encoding="utf8") as env:
    for k,v in {"ATLAS_QA_ROOT":root,"ATLAS_QA_EXE":exe,"ATLAS_QA_OUTPUT":output,"ATLAS_QA_VERSION":version,"NODE_PATH":pathlib.Path(os.environ["RUNNER_TEMP"])/"atlas-qa-driver"/"node_modules"}.items():
        env.write(f"{k}={v}\n")
print("Verified package", name, expected)
