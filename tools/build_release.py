"""Builds the Windows download: dist/Riffinery-<version>-win64.zip

    python tools/build_release.py 1.0.0 --python <venv python with pyinstaller and pedalboard>

Riffinery.exe is Node.js with tools/launcher.js inside (Node "single executable application").
bridge/RiffineryBridge.exe is tools/vst_bridge.py packed with PyInstaller.
Needs Node.js 22 (npx fetches postject and rcedit) and the committed files of this repository.
"""
import argparse, glob, json, os, shutil, subprocess, sys, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor

ap = argparse.ArgumentParser()
ap.add_argument('version')
ap.add_argument('--python', default=sys.executable)
a = ap.parse_args()
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
DIST, WORK = os.path.join(ROOT, 'dist'), os.path.join(ROOT, 'dist', 'work')
OUT = os.path.join(DIST, 'Riffinery')
ICON = os.path.join(ROOT, 'tools', 'riffinery.ico')
FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
SKIP = ('.git', '.claude/', 'dist/', 'Start Riffinery.bat')


def run(*cmd, **k):
    print('>', *cmd, flush=True)
    subprocess.run(cmd, check=True, cwd=k.pop('cwd', ROOT), **k)


def build_exe():
    node = subprocess.check_output(['node', '-p', 'process.execPath'], text=True).strip()
    exe, blob, cfg = (os.path.join(WORK, f) for f in ('Riffinery.exe', 'sea.blob', 'sea.json'))
    json.dump({'main': 'tools/launcher.js', 'output': blob, 'disableExperimentalSEAWarning': True}, open(cfg, 'w'))
    run('node', '--experimental-sea-config', cfg)
    shutil.copy(node, exe)
    # name and icon first: rcedit must not touch the file after the script is inside
    js = "require('rcedit')"
    run('npm.cmd', 'install', '--no-save', '--no-audit', '--no-fund', '--prefix', WORK, 'rcedit@4.0.1', 'postject@1.0.0-alpha.6')
    opts = {'icon': ICON, 'file-version': a.version, 'product-version': a.version, 'version-string': {
        'ProductName': 'Riffinery', 'FileDescription': 'Riffinery', 'InternalName': 'Riffinery', 'OriginalFilename': 'Riffinery.exe',
        'CompanyName': 'HollandTS', 'LegalCopyright': 'GPL-3.0-or-later. Contains Node.js (MIT), see licenses/'}}
    run('node', '-e', f"let r={js};(r.rcedit||r)({json.dumps(exe)},{json.dumps(opts)}).catch(e=>{{console.error(e);process.exit(1)}})", cwd=WORK)
    run('node', os.path.join(WORK, 'node_modules', 'postject', 'dist', 'cli.js'), exe, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', FUSE)


def build_bridge():
    run(a.python, '-m', 'PyInstaller', '--noconfirm', '--clean', '--log-level', 'WARN', '--name', 'RiffineryBridge', '--icon', ICON,
        '--collect-all', 'pedalboard', '--exclude-module', 'tkinter', '--distpath', os.path.join(WORK, 'bridge'),
        '--workpath', os.path.join(WORK, 'pyi'), '--specpath', WORK, os.path.join(ROOT, 'tools', 'vst_bridge.py'))


def licenses(dst):
    """the license texts of everything that is inside the two .exe files"""
    os.makedirs(dst)
    v = subprocess.check_output(['node', '-v'], text=True).strip()
    urllib.request.urlretrieve(f'https://raw.githubusercontent.com/nodejs/node/{v}/LICENSE', os.path.join(dst, 'Node.js.txt'))
    q = "import sys,site,json;print(json.dumps([sys.base_prefix,site.getsitepackages()]))"
    base, sites = json.loads(subprocess.check_output([a.python, '-c', q], text=True))
    shutil.copy(os.path.join(base, 'LICENSE.txt'), os.path.join(dst, 'Python.txt'))
    for pkg in ('pedalboard', 'numpy', 'pyinstaller'):
        found = [f for s in sites for pat in ('LICEN*', 'COPYING*', 'licenses/**/*') for f in glob.glob(os.path.join(s, pkg + '-*.dist-info', pat), recursive=True) if os.path.isfile(f)]
        if not found:
            raise SystemExit('no licence text found for ' + pkg)
        with open(os.path.join(dst, pkg + '.txt'), 'w', encoding='utf-8') as o:
            for f in sorted(set(found)):
                o.write(f'===== {os.path.basename(f)} =====\n\n' + open(f, encoding='utf-8', errors='replace').read() + '\n\n')


shutil.rmtree(WORK, ignore_errors=True)
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(WORK)
with ThreadPoolExecutor(2) as ex:
    for f in [ex.submit(build_exe), ex.submit(build_bridge)]:
        f.result()
files = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().split('\0')
for f in files:
    if f and not f.startswith(SKIP):
        os.makedirs(os.path.dirname(os.path.join(OUT, f)), exist_ok=True)
        shutil.copy(os.path.join(ROOT, f), os.path.join(OUT, f))
shutil.copy(os.path.join(WORK, 'Riffinery.exe'), OUT)
shutil.copytree(os.path.join(WORK, 'bridge', 'RiffineryBridge'), os.path.join(OUT, 'bridge'))
licenses(os.path.join(OUT, 'licenses'))
name = os.path.join(DIST, f'Riffinery-{a.version}-win64.zip')
with zipfile.ZipFile(name, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for d, _, fs in os.walk(OUT):
        for f in fs:
            p = os.path.join(d, f)
            z.write(p, os.path.relpath(p, DIST), zipfile.ZIP_STORED if f.endswith(('.ogg', '.flac')) else None)
print('done:', name, round(os.path.getsize(name) / 1048576, 1), 'MB')
