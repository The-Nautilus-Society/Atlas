#!/usr/bin/env python3
import base64, hashlib, json, os, pathlib, re, subprocess, sys, tempfile, time, zipfile
REPO = 'The-Nautilus-Society/Atlas'
EXPECTED_COMMIT = '99808ba3e743c68ed675c1e61cb20a737d134c06'
tag = sys.argv[1]
assert tag in ('v0.9.19-nightly.585', 'v0.9.19')
version = tag[1:]
nightly = 'nightly' in version
channel = 'nightly' if nightly else 'stable'
feed_prefix = 'nightly' if nightly else 'latest'
base = 'Atlas-' + version + '-windows-x64.zip'
expected = {base, base+'.sha256', base+'.staged.json', base+'.staged.sig',
            'Atlas-Setup-'+version+'.exe', 'Atlas-Setup-'+version+'.exe.blockmap',
            'Atlas-'+version+'.AppImage', 'atlas_'+version+'_amd64.deb', 'atlas-'+version+'.pacman',
            feed_prefix+'.yml', feed_prefix+'-linux.yml'}
def gh(*args):
    return subprocess.check_output(['gh', *args])
def digest(file, algorithm='sha256'):
    with file.open('rb') as source:
        return hashlib.file_digest(source, algorithm)
def verify_metadata():
    ref = json.loads(gh('api', f'repos/{REPO}/git/ref/tags/{tag}'))
    assert ref['object']['type'] == 'commit' and ref['object']['sha'] == EXPECTED_COMMIT
    release = json.loads(gh('api', f'repos/{REPO}/releases/tags/{tag}'))
    assert release['prerelease'] == nightly
    assets = {a['name']: a for a in release['assets']}
    if release['draft'] or not expected.issubset(assets):
        return None
    assert set(assets) == expected
    assert all(a['state'] == 'uploaded' and re.fullmatch(r'sha256:[0-9a-f]{64}', a['digest']) for a in assets.values())
    return assets
# Child verification watches only the two immutable tags for up to ten minutes.
for _ in range(60):
    try:
        assets = verify_metadata()
    except subprocess.CalledProcessError:
        assets = None
    if assets:
        break
    time.sleep(10)
else:
    raise RuntimeError('Release never became ready')
with tempfile.TemporaryDirectory(prefix='atlas-verify-') as folder:
    root = pathlib.Path(folder)
    subprocess.run(['gh','release','download',tag,'-R',REPO,'--dir',folder,'--pattern','*'],check=True)
    for name, info in assets.items():
        p = root/name
        assert p.is_file() and p.stat().st_size == info['size']
        assert 'sha256:'+digest(p).hexdigest() == info['digest'], name
    print(f'{tag}: all {len(assets)} published assets match GitHub SHA256 and sizes')
    archive = root/base
    manifest_path = root/(base+'.staged.json')
    signature = root/(base+'.staged.sig')
    assert signature.stat().st_size == 64
    subprocess.run(['openssl','pkeyutl','-verify','-pubin','-inkey','build/atlas-windows-update-public.pem',
                    '-sigfile',str(signature),'-rawin','-in',str(manifest_path)],check=True)
    m = json.loads(manifest_path.read_bytes())
    assert (m['schema'],m['product'],m['platform'],m['arch'],m['version'],m['channel']) == (2,'Atlas','win32','x64',version,channel)
    assert m['archive']['name'] == base and m['archive']['size'] == archive.stat().st_size
    assert m['archive']['sha256'] == digest(archive).hexdigest()
    assert (root/(base+'.sha256')).read_text().strip() == m['archive']['sha256']+'  '+base
    files = {f['path']:f for f in m['files']}
    assert len(files) == len(m['files'])
    with zipfile.ZipFile(archive) as z:
        members = [i for i in z.infolist() if not i.is_dir()]
        assert len(members) == len(files) and {i.filename for i in members} == set(files)
        for info in members:
            f = files[info.filename]
            assert info.file_size == f['size']
            with z.open(info) as read:
                assert hashlib.file_digest(read,'sha256').hexdigest() == f['sha256'], info.filename
    print(f'{tag}: Ed25519 public pin verified; exact signed ZIP inventory {len(files)} files')
    for feed in (feed_prefix+'.yml',feed_prefix+'-linux.yml'):
        yaml = (root/feed).read_text()
        def field(name):
            return re.search(r'^'+name+r':\s*(\S+)\s*$',yaml,re.M)[1].strip("'\"")
        assert field('version') == version
        primary = field('path')
        sha = field('sha512')
        assert primary in assets
        assert base64.b64encode(digest(root/primary,'sha512').digest()).decode() == sha
        pairs = re.findall(r'^\s*-\s+url:\s*(\S+)\s*\n\s+sha512:\s*(\S+)',yaml,re.M)
        assert pairs and (primary,sha) in pairs
        for name, h in pairs:
            assert name in assets
            assert base64.b64encode(digest(root/name,'sha512').digest()).decode() == h
        print(f'{tag}: verified {feed} version, {len(pairs)} payload SHA512 entries and primary {primary}')
print('PASS: signed public release fully verified')
