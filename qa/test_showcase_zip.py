"""Offline extraction boundary test. Dummy text files are never executed."""
import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
import zipfile

SCRIPT = pathlib.Path(__file__).with_name("extract_showcase_zip.py")

class ShowcaseZipTest(unittest.TestCase):
    def run_fixture(self, extra=None, wrong_hash=False, existing=False):
        with tempfile.TemporaryDirectory() as temp:
            base = pathlib.Path(temp)
            root = base / "atlas-browse-disposable-qa"
            root.mkdir()
            if existing:
                (root / "application").mkdir()
                (root / "application" / "keep.txt").write_text("unrelated")
            files = {"Atlas.exe": b"Dummy, not an executable", "resources/app.asar": b"Dummy runtime fixture"}
            manifest = {"files": [{"path":name,"size":len(content),
                                    "sha256":hashlib.sha256(content).hexdigest()} for name,content in files.items()]}
            if wrong_hash:
                manifest["files"][0]["sha256"] = "0"*64
            inventory = base/"inventory.json"
            inventory.write_text(json.dumps(manifest))
            archive = base/"fixture.zip"
            with zipfile.ZipFile(archive,"w") as z:
                for name,content in files.items():
                    z.writestr(name,content)
                if extra is not None:
                    z.writestr(extra,b"not in signed inventory")
            result = subprocess.run([sys.executable,str(SCRIPT),str(archive),str(inventory),
                                     hashlib.sha256(inventory.read_bytes()).hexdigest(),str(root)],capture_output=True)
            if extra is None and not wrong_hash and not existing:
                self.assertEqual(result.returncode,0,result.stderr.decode())
                for name,content in files.items():
                    self.assertEqual((root/"application"/name).read_bytes(),content)
            else:
                self.assertNotEqual(result.returncode,0)
                self.assertFalse((root/"escaped.txt").exists())
                if existing:
                    self.assertEqual((root/"application"/"keep.txt").read_text(),"unrelated")

    def test_valid_fixture(self):
        self.run_fixture()

    def test_unlisted_or_traversing_entry(self):
        self.run_fixture(extra="../escaped.txt")
        self.run_fixture(extra="unknown.txt")

    def test_wrong_signed_digest(self):
        self.run_fixture(wrong_hash=True)

    def test_never_replace_existing_directory(self):
        self.run_fixture(existing=True)

if __name__ == "__main__":
    unittest.main()
