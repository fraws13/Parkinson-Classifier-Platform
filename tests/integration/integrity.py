"""Use a reviewed digest and the committed blob as independent model references."""

import hashlib
import os
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[2]
BASELINE_MODEL = '6d6b3549cf9f5a8906bdd6a459a412f61abaff49473547be8ea5c7c4d2aac9c7'
MODEL = 'models/pipeline.joblib'


def git(executable, *args):
    return subprocess.check_output(
        [executable, '--no-optional-locks', '-C', str(ROOT), *args],
        stderr=subprocess.DEVNULL, timeout=30,
    )


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def snapshot(executable):
    tracked = git(executable, 'ls-files', '-z')
    local = git(executable, 'ls-files', '-z', '--others', '--exclude-standard')
    index = hashlib.sha256()
    for path in sorted(set((tracked + local).split(b'\0')) - {b''}):
        file = ROOT / os.fsdecode(path)
        index.update(path + b'\0')
        if file.is_symlink():
            index.update(b'link\0' + os.fsencode(os.readlink(file)))
        elif file.is_file():
            index.update(b'file\0' + hashlib.sha256(file.read_bytes()).digest())
        else:
            index.update(b'other\0')
    return {
        'commit': git(executable, 'rev-parse', 'HEAD').decode().strip(),
        'dirty': bool(git(executable, 'status', '--porcelain=v1')),
        'checkout_sha256': index.hexdigest(),
        'refs_sha256': sha256(git(executable, 'for-each-ref', '--format=%(refname) %(objectname)',
                                  'refs/heads', 'refs/remotes')),
    }


def stage_model(executable, approved, target):
    source = ROOT / MODEL
    committed = git(executable, 'cat-file', 'blob', 'HEAD:' + MODEL)
    if source.is_symlink() or source.parent.is_symlink():
        raise ValueError('Model source must be a regular checkout file')
    if sha256(committed) != approved or sha256(source.read_bytes()) != approved:
        raise ValueError('Model digest or committed provenance differs from approved reference')
    target.write_bytes(committed)
    target.chmod(0o644)
