"""Opt-in B4 negative controls. Only fresh labelled disposable volumes are mutated."""

import argparse
import json
from pathlib import Path
import re
import secrets
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'deploy/nginx'))
from tls_volume import HELPER, LABEL, TARGET, TLSError, Volume, check, local


def rejected(fn):
    try:
        fn()
    except TLSError:
        return
    raise TLSError('Expected a fail-closed result')


def run(context, image_id):
    docker = local('docker', context)
    check(re.fullmatch('sha256:[0-9a-f]{64}', image_id), 'Use the full local candidate ID')
    check(docker('image', 'inspect', '--format', '{{.Id}}', image_id).strip() == image_id, 'Image mismatch')
    name = 'parkinson-tls-b4-test-' + secrets.token_hex(12)
    volume = Volume(docker, name)
    check(not volume.exists(), 'Test name collision')
    results = {}

    def record(case):
        results[case] = 'PASS'
        print(json.dumps({case: 'PASS'}), flush=True)

    def interrupted(*args, **kwargs):
        if kwargs.get('name') == 'TLS generate':
            raise TLSError('Simulated interruption before generation')
        return docker(*args, **kwargs)

    rejected(Volume(interrupted, name).create)
    check(not volume.exists(), 'Failed provisioning left storage behind')
    record('provisioning_failure_cleanup')

    with tempfile.TemporaryDirectory(prefix=name) as tmp:
        staged = Path(tmp) / 'nginx.conf'
        source = (ROOT / 'deploy/nginx/nginx.conf').read_text(encoding='utf-8-sig')
        redirect = 'return 301 https://$host$request_uri;'
        check(source.count(redirect) == 1, 'Expected exactly one redirect')
        staged.write_text(source.replace(redirect, 'return 301 https://127.0.0.1:19443$request_uri;'),
                          encoding='utf-8')

        def container(*args):
            return docker('run', '--rm', '--pull', 'never', '--network', 'none', '--user', '101:101',
                          '--name', name + '-' + secrets.token_hex(5), '--label', LABEL + '.test=' + name,
                          '--log-driver', 'none', '--read-only', '--cap-drop', 'ALL', '--pids-limit', '64',
                          '--security-opt', 'no-new-privileges=true', *args, name='B4 disposable control')

        def fail_closed(condition, error):
            for layout in ('embedded', 'staged'):
                args = []
                if layout == 'staged':
                    args.extend(['--mount', f'type=bind,source={staged},target=/etc/nginx/nginx.conf,readonly'])
                if condition != 'absent':
                    volume.verify_identity()
                    args.extend(['--mount', f'type=volume,source={name},target={TARGET},readonly,volume-nocopy'])
                # Test startup itself. Timeout or an unrelated startup failure cannot pass.
                result = container(*args, '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=32m,uid=101,gid=101,mode=0700',
                                   '--add-host', 'api:127.0.0.1', '--entrypoint', '/bin/sh', image_id, '-ec',
                                   """rc=0
                                   timeout 5 nginx -g 'daemon off;' >/tmp/diag 2>&1 || rc=$?
                                   test "$rc" = 1
                                   grep -q '/etc/nginx/certs/server\\.' /tmp/diag
                                   grep -qi "$1" /tmp/diag
                                   echo rejected""", 'check', error)
                check(result.strip() == 'rejected', 'Unexpected startup outcome')
                record(layout + '_' + condition)

        fail_closed('absent', 'No such file')
        receipt = volume.create()['receipt']
        try:
            rejected(volume.create)
            record('collision')
            rejected(lambda: volume.remove('0' * 32))
            volume.verify_identity(receipt)
            record('wrong_receipt')
            rejected(lambda: Volume(docker, name, 'parkinson-it-' + secrets.token_hex(12)))
            record('integration_cannot_target_demo')

            def mutate(code):
                volume.verify_identity(receipt)
                volume.empty_consumers()
                container('--mount', f'type=volume,source={name},target={TARGET},volume-nocopy',
                          '--entrypoint', 'python', HELPER, '-I', '-B', '-c',
                          "import os; os.chdir('/etc/nginx/certs'); " + code)
                rejected(volume.validate)

            mutate("os.chmod('server.key', 0)")
            fail_closed('unreadable', 'Permission denied')
            mutate("os.chmod('.', 0o700); os.unlink('server.key'); os.chmod('.', 0o500)")
            fail_closed('incomplete', 'No such file')
            mutate("os.chmod('.', 0o700); os.unlink('server.crt'); os.chmod('.', 0o500)")
            fail_closed('empty', 'No such file')
        finally:
            volume.remove(receipt)
        check(not volume.exists(), 'Test volume remains')
        record('verified_cleanup')
    return results


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--context', required=True)
    parser.add_argument('--image-id', required=True)
    args = parser.parse_args()
    run(args.context, args.image_id)
