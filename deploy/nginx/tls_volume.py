"""Disposable, self-signed loopback TLS for the Compose demo and integration runs."""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import subprocess
import sys


# Same multi-platform base as B2/B3. No application image or host OpenSSL needed.
HELPER = 'python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016'
TARGET = '/etc/nginx/certs'
LABEL = 'org.parkinson.tls'
RUN_LABEL = 'org.parkinson.integration.run'
DEMO = re.compile(r'parkinson-tls-[a-z0-9][a-z0-9-]{0,62}')
PROJECT = re.compile(r'parkinson-it-[a-f0-9]{24}')


class TLSError(RuntimeError):
    """Fixed diagnostics only. Never include Docker output."""


def check(ok, message):
    if not ok:
        raise TLSError(message)


def local(docker, context):
    env = {k: v for k, v in os.environ.items() if k.upper() not in
           ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH')}

    def call(*args, data=None, timeout=40, name='TLS Docker command'):
        try:
            result = subprocess.run([docker, '--context', context, *args], env=env, input=data,
                                    capture_output=True, encoding='utf-8', timeout=timeout)
        except (OSError, subprocess.SubprocessError, UnicodeError):
            raise TLSError(name + ' unavailable') from None
        check(result.returncode == 0, name + ' failed')
        return result.stdout

    check(call('context', 'show').strip() == context, 'Unexpected Docker context')
    endpoint = call('context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}').strip()
    check(endpoint.startswith(('npipe://', 'unix://')), 'Use a local Docker endpoint')
    check(call('version', '--format', '{{.Server.Os}}').strip() == 'linux', 'Linux containers required')
    return call


# Executed on stdin by the pinned helper. The only data mount is the dedicated volume.
PROBE = r"""
import base64, errno, json, os, stat, subprocess, sys
from pathlib import Path

root = Path('/etc/nginx/certs')
action = sys.argv[1]
uid = {'prepare': 0, 'generate': 101, 'owner': 101, 'other': 65532}[action]
assert os.geteuid() == os.getegid() == uid and set(os.getgroups()) <= {uid}
status = dict(line.split(':', 1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
caps = int(action == 'prepare')
assert int(status['CapEff'], 16) == int(status['CapBnd'], 16) == caps
assert int(status['NoNewPrivs']) == 1
assert Path('/sys/fs/cgroup/pids.max').read_text().strip() == '32'
mounts = [line.split() for line in Path('/proc/self/mountinfo').read_text().splitlines()]
tls, = [m for m in mounts if m[4] == str(root)]
system, = [m for m in mounts if m[4] == '/']
fs = tls[tls.index('-') + 1]
assert fs in ('ext4', 'xfs', 'btrfs', 'zfs')
assert 'ro' in system[5].split(',')
readonly = action in ('owner', 'other')
assert ('ro' if readonly else 'rw') in tls[5].split(',')
result = dict(uid=uid, gid=uid, groups=os.getgroups(), caps=caps, bounding=caps, no_new_privs=True,
              filesystem=fs, mount=tls[5], root=system[5], pid_limit=32)

def directory(owner, mode):
    info = root.lstat()
    assert info.st_uid == info.st_gid == owner and info.st_mode == stat.S_IFDIR | mode

def openssl(*args):
    return subprocess.check_output(['openssl', *args], stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def attempt(operation):
    try:
        operation()
        return 'allowed'
    except OSError as error:
        return errno.errorcode[error.errno]

if action == 'prepare':
    assert not list(root.iterdir()) and root.lstat().st_uid == 0
    root.chmod(0o700)
    os.chown(root, 101, 101)
    directory(101, 0o700)
elif action == 'generate':
    directory(101, 0o700)
    assert not list(root.iterdir())
    os.chdir(root)
    os.umask(0o077)
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes',
                    '-days', sys.argv[2], '-subj', '/CN=localhost',
                    '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
                    '-keyout', 'server.key', '-out', 'server.crt'],
                   check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for name in ('server.crt', 'server.key'):
        os.chmod(name, 0o400)
    root.chmod(0o500)
else:
    directory(101, 0o500)
    key = root / 'server.key'
    result.update(directory='101:101 0500', traverse=attempt(lambda: os.chdir(root)),
                  listing=attempt(lambda: os.listdir(root)),
                  read_open=attempt(lambda: os.close(os.open(key, os.O_RDONLY | os.O_NOFOLLOW))),
                  write_open=attempt(lambda: os.close(os.open(key, os.O_WRONLY | os.O_NOFOLLOW))))
    assert result['write_open'] in ('EACCES', 'EROFS')
    expected = 'allowed' if uid == 101 else 'EACCES'
    assert result['traverse'] == result['listing'] == result['read_open'] == expected
    if uid == 101:
        assert sorted(os.listdir(root)) == ['server.crt', 'server.key']
        for name in ('server.crt', 'server.key'):
            info = os.lstat(name)
            assert info.st_uid == info.st_gid == 101 and info.st_nlink == 1
            assert info.st_mode == stat.S_IFREG | 0o400
        assert openssl('pkey', '-in', 'server.key', '-pubout') == openssl('x509', '-in', 'server.crt', '-pubkey', '-noout')
        san = openssl('x509', '-in', 'server.crt', '-noout', '-ext', 'subjectAltName')
        assert set(san.splitlines()[1].strip().split(b', ')) == {b'DNS:localhost', b'IP Address:127.0.0.1'}
        for option, expected in (('-verify_ip', '127.0.0.1'), ('-verify_hostname', 'localhost')):
            openssl('verify', '-CAfile', 'server.crt', '-check_ss_sig', option, expected, 'server.crt')
        openssl('x509', '-in', 'server.crt', '-checkend', '60', '-noout')
        # Export only re-encoded X.509 DER. Never copy or concatenate source PEM files.
        der = openssl('x509', '-in', 'server.crt', '-outform', 'DER')
        result.update(files='two regular 101:101 0400', pair=True, sans=True, valid=True,
                      certificate=base64.b64encode(der).decode())
print(json.dumps(result))
"""


class Volume:
    def __init__(self, docker, name, project=None):
        if project is None:
            check(DEMO.fullmatch(name), 'Expected parkinson-tls-<demo name>')
        else:
            check(PROJECT.fullmatch(project) and name == project + '_tls', 'Incorrect integration TLS target')
        self.name, self.docker, self.project = name, docker, project
        self.labels = {LABEL: 'integration' if project else 'demo'}
        if project:
            self.labels[RUN_LABEL] = project
        self.receipt = None

    def exists(self):
        return self.name in self.docker('volume', 'ls', '-q').splitlines()

    def verify_identity(self, receipt=None):
        current = json.loads(self.docker('volume', 'inspect', self.name, '--format',
                                        '{{json .}}', name='TLS volume inspection'))
        labels = current['Labels'] or {}
        identifier = labels.get(LABEL + '.id', '')
        check(current['Name'] == self.name and current['Driver'] == current['Scope'] == 'local'
              and not current['Options'] and re.fullmatch('[a-f0-9]{32}', identifier)
              and labels == {**self.labels, LABEL + '.id': identifier}
              and (receipt is None or receipt == identifier)
              and (self.receipt is None or self.receipt == identifier), 'Unexpected TLS volume identity or driver')
        self.receipt = identifier
        return identifier

    def consumers(self):
        return self.docker('container', 'ls', '-aq', '--no-trunc', '--filter', 'volume=' + self.name).splitlines()

    def empty_consumers(self):
        check(not self.consumers(), 'TLS volume already has attached consumers')

    def probe(self, action):
        self.verify_identity()
        writing = action in ('prepare', 'generate')
        if writing:
            self.empty_consumers()
        uid = {'prepare': 0, 'generate': 101, 'owner': 101, 'other': 65532}[action]
        mount = f'type=volume,source={self.name},target={TARGET},volume-nocopy'
        args = ['run', '--rm', '-i', '--pull', 'never', '--network', 'none', '--read-only',
                '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges=true', '--pids-limit', '32',
                '--user', f'{uid}:{uid}', '--log-driver', 'none', '--name', self.name + '-' + action + '-' + secrets.token_hex(4),
                '--label', LABEL + '.id=' + self.receipt, '--mount', mount if writing else mount + ',readonly']
        if action == 'prepare':
            args.extend(['--cap-add', 'CHOWN'])
        text = self.docker(*args, '--entrypoint', 'python', HELPER, '-I', '-B', '-', action,
                           '1' if self.project else '30', data=PROBE, name='TLS ' + action)
        return json.loads(text)

    def validate(self, public_file=None):
        self.verify_identity()
        before = self.consumers()
        for cid in before:
            mounts = json.loads(self.docker('container', 'inspect', cid, '--format', '{{json .Mounts}}'))
            matches = [m for m in mounts if m.get('Name') == self.name]
            check(len(matches) == 1 and not matches[0]['RW'] and matches[0]['Destination'] == TARGET,
                  'Unexpected TLS consumer mount')
        owner = self.probe('owner')
        other = self.probe('other')
        self.verify_identity()
        check(sorted(before) == sorted(self.consumers()), 'TLS consumers changed during validation')
        der = base64.b64decode(owner.pop('certificate'), validate=True)
        pem = ssl.DER_cert_to_PEM_cert(der)
        trust = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        trust.load_verify_locations(cadata=pem)
        if public_file:
            check(public_file.suffix == '.crt', 'Use a new .crt path for public export')
            with public_file.open('x', encoding='ascii', newline='\n') as stream:
                stream.write(pem)
        return dict(volume=self.name, receipt=self.receipt, owner=owner, unrelated=other,
                    certificate_sha256=hashlib.sha256(der).hexdigest())

    def create(self, public_file=None):
        check(not self.exists(), 'Refusing existing TLS volume')
        if public_file:
            check(not public_file.exists(), 'Refusing existing certificate output')
        # Docker volume create can return an existing volume after a race.
        # The unique receipt must match before any writable operation or cleanup.
        identifier = secrets.token_hex(16)
        labels = {**self.labels, LABEL + '.id': identifier}
        args = [arg for k, v in labels.items() for arg in ('--label', k + '=' + v)]
        self.docker('volume', 'create', '--driver', 'local', *args, self.name)
        self.verify_identity(identifier)
        try:
            prepare = self.probe('prepare')
            self.empty_consumers()
            generate = self.probe('generate')
            self.empty_consumers()
            return dict(prepare=prepare, generate=generate, **self.validate(public_file))
        except BaseException:
            self.remove(identifier)
            raise

    def remove(self, receipt):
        check(receipt and self.verify_identity(receipt) == receipt, 'TLS receipt mismatch')
        self.empty_consumers()
        self.docker('volume', 'rm', self.name, name='Remove verified TLS volume')
        check(not self.exists(), 'TLS volume removal incomplete')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('create', 'validate', 'remove'))
    parser.add_argument('--context', required=True)
    parser.add_argument('--volume', default='parkinson-tls-demo')
    parser.add_argument('--public-cert', type=Path)
    parser.add_argument('--receipt')
    args = parser.parse_args()
    try:
        volume = Volume(local('docker', args.context), args.volume)
        if args.action == 'remove':
            check(not args.public_cert and args.receipt, 'Removal requires --receipt and no export')
            volume.remove(args.receipt)
            print('Removed verified demo TLS volume')
        else:
            check(args.receipt is None, 'Use --receipt only for removal')
            fn = volume.create if args.action == 'create' else volume.validate
            print(json.dumps(fn(args.public_cert), indent=2))
    except (TLSError, ValueError, OSError, KeyError, TypeError) as exc:
        sys.exit(str(exc) if isinstance(exc, TLSError) else 'TLS operation failed safely')


if __name__ == '__main__':
    main()
