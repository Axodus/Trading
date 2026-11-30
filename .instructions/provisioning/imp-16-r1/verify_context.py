"""Verify and extract IMP-16 build inputs without Docker; no assert statements."""
import argparse
import hashlib
import json
from pathlib import Path
import stat
import tarfile


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def extract(destination):
    folder = Path(__file__).resolve().parent / 'context'
    identity_path = folder.parent / 'IDENTITY.json'
    identity = json.loads(identity_path.read_text())
    require(identity.get('version') == 'IMP-16-R1', 'CONTEXT_IDENTITY_VERSION_INVALID')
    root = folder.parent.parents[2]
    entries = identity.get('files')
    require(isinstance(entries, list), 'CONTEXT_IDENTITY_INVALID')
    hashes = {item['path']: item['sha256'] for item in entries}
    for path in (Path(__file__).resolve(), folder / 'BUILD-CONTEXT.json', folder / 'IMP-16-BUILD-CONTEXT.tar.gz'):
        key = path.relative_to(root).as_posix()
        require(key in hashes and digest(path.read_bytes()) == hashes[key], 'CONTEXT_IDENTITY_DRIFT:' + key)
    manifest_path = folder / 'BUILD-CONTEXT.json'
    manifest = json.loads(manifest_path.read_text())
    archive_path = folder / manifest['archive']
    require(digest(archive_path.read_bytes()) == manifest['archiveSha256'], 'CONTEXT_ARCHIVE_DIGEST_MISMATCH')
    require(manifest['archiveSha256'] == identity.get('contextArchiveSha256'), 'CONTEXT_IDENTITY_ARCHIVE_MISMATCH')
    require(destination.is_absolute() and not destination.exists(), 'DESTINATION_MUST_BE_NEW_ABSOLUTE_DIRECTORY')
    expected = {entry['path']: entry for entry in manifest['files']}
    require(len(expected) == manifest['fileCount'] == 825, 'CONTEXT_MANIFEST_COUNT_INVALID')
    with tarfile.open(archive_path, 'r:gz') as archive:
        members = archive.getmembers()
        require(len(members) == len(expected), 'CONTEXT_MEMBER_COUNT_MISMATCH')
        require({member.name for member in members} == set(expected), 'CONTEXT_MEMBER_SET_MISMATCH')
        verified = []
        for member in members:
            path = Path(member.name)
            require(not path.is_absolute() and '..' not in path.parts and '.' not in path.parts, 'CONTEXT_PATH_UNSAFE')
            require(member.isfile() and not member.issym() and not member.islnk(), 'CONTEXT_MEMBER_TYPE_INVALID')
            entry = expected[member.name]
            require(member.size == entry['bytes'] and member.mode == entry['mode'], 'CONTEXT_MEMBER_METADATA_MISMATCH')
            stream = archive.extractfile(member)
            require(stream is not None, 'CONTEXT_MEMBER_UNREADABLE')
            data = stream.read()
            require(len(data) == entry['bytes'] and digest(data) == entry['sha256'], 'CONTEXT_MEMBER_DIGEST_MISMATCH:' + member.name)
            verified.append((member.name, data, member.mode))
    destination.mkdir(mode=0o700)
    destination.chmod(0o700)
    require(stat.S_IMODE(destination.stat().st_mode) == 0o700, 'CONTEXT_ROOT_MODE_INVALID')
    for name, data, mode in verified:
        target = destination / name
        target.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        parent = target.parent
        while parent != destination:
            parent.chmod(0o755)
            require(stat.S_IMODE(parent.stat().st_mode) == 0o755, 'CONTEXT_DIRECTORY_MODE_INVALID')
            parent = parent.parent
        target.write_bytes(data)
        target.chmod(mode)
        require(stat.S_IMODE(target.stat().st_mode) == mode, 'CONTEXT_FILE_MODE_INVALID')
    print(json.dumps({'status':'CONTEXT_VERIFIED_AND_EXTRACTED','files':len(verified),'archiveSha256':manifest['archiveSha256'],'destination':str(destination)}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--destination', required=True, type=Path)
    extract(parser.parse_args().destination)
