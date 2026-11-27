"""Package reviewed, pinned third-party skills; never execute their contents."""
from pathlib import Path, PurePosixPath
import argparse, hashlib, io, json, re, stat, zipfile

root = Path(__file__).resolve().parent
args = argparse.ArgumentParser()
args.add_argument('--source-dir', required=True, type=Path)
source_dir = args.parse_args().source_dir
spec = json.loads((root / 'sources.json').read_text())
catalog_path = root.parents[2] / 'packages/shared/src/domain/skill-catalog.json'
previous = {entry['name']: entry for entry in json.loads(catalog_path.read_text())} if catalog_path.exists() else {}
archives = {}
for key, source in spec['sources'].items():
    data = (source_dir / (key + '.zip')).read_bytes()
    if hashlib.sha256(data).hexdigest() != source['sha256']:
        raise ValueError('Pinned source checksum mismatch: ' + key)
    archives[key] = zipfile.ZipFile(io.BytesIO(data))

entries = []
for source_key, name, title, summary, description, requirements in spec['skills']:
    version = spec['package_versions'][name]
    if not re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', version):
        raise ValueError('Invalid package version: ' + name)
    source = spec['sources'][source_key]
    archive = archives[source_key]
    prefix = archive.namelist()[0] + 'skills/' + name + '/'
    files = {}
    for info in archive.infolist():
        if not info.filename.startswith(prefix) or info.is_dir():
            continue
        relative = info.filename[len(prefix):]
        if '..' in PurePosixPath(relative).parts or relative.startswith('/') or stat.S_ISLNK(info.external_attr >> 16):
            raise ValueError('Unsafe upstream path')
        files[relative] = archive.read(info)
    if 'SKILL.md' not in files:
        raise ValueError('Missing skill: ' + name)
    if source_key == 'copilot':
        files['LICENSE'] = archive.read(archive.namelist()[0] + 'LICENSE')
    elif not files.get('LICENSE.txt', b'').lstrip().startswith(b'Apache License'):
        raise ValueError('Unreviewed skill license: ' + name)
    provenance = {**source, 'skill':name, 'path':'skills/'+name, 'package_version':version, 'instructions_modified':False}
    files['TENSO-SOURCE.json'] = (json.dumps(provenance, indent=2) + '\n').encode()
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as package:
        for path, content in sorted(files.items()):
            info = zipfile.ZipInfo(name + '/' + path, date_time=(2020,1,1,0,0,0))
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            package.writestr(info, content)
    package_bytes = output.getvalue()
    package_hash = hashlib.sha256(package_bytes).hexdigest()
    prior = previous.get(name)
    if prior and prior['sha256'] != package_hash and tuple(map(int, version.split('.'))) <= tuple(map(int, prior['version'].split('.'))):
        raise ValueError('Changed package requires a higher version: ' + name)
    (root / 'packages' / (name+'.zip')).write_bytes(package_bytes)
    (root / 'previews' / (name+'.md')).write_bytes(files['SKILL.md'])
    entries.append({'name':name,'title':title,'summary':summary,'description':description,'requirements':requirements,'publisher':source['publisher'],'license':source['license'],'repository':source['repository'],'revision':source['revision'],'version':version,'size':len(package_bytes),'sha256':package_hash,'previewSize':len(files['SKILL.md']),'previewSha256':hashlib.sha256(files['SKILL.md']).hexdigest()})
for entry in entries:
    digest = hashlib.sha256()
    with zipfile.ZipFile(root / 'packages' / (entry['name'] + '.zip')) as package:
        for item in sorted(package.infolist(), key=lambda item: item.filename):
            if item.is_dir(): continue
            relative = item.filename[len(entry['name']) + 1:]
            content = package.read(item)
            digest.update(json.dumps([relative, bool((item.external_attr >> 16) & 0o111), len(content)], ensure_ascii=False, separators=(',', ':')).encode())
            digest.update(content)
    release = {key: entry[key] for key in ('sha256', 'version', 'revision', 'repository')}
    release['contentSha256'] = digest.hexdigest()
    entry['releases'] = [item for item in previous.get(entry['name'], {}).get('releases', []) if item['sha256'] != entry['sha256']] + [release]
(root.parents[2] / 'packages/shared/src/domain/skill-catalog.json').write_text(json.dumps(entries, indent=2, ensure_ascii=False)+'\n')
print(json.dumps({'skills':len(entries),'package_bytes':sum(e['size'] for e in entries),'preview_bytes':sum(e['previewSize'] for e in entries)}))
