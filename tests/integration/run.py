"""Run the integration suite against local images without pulling or building."""

import argparse
import base64
from collections import Counter
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time

from browser_session import run_browser_session
from database_checks import NAME, NOTE, PSQL, observe, status
from docker_stack import EnvironmentError, SERVICES, Stack, command, require, verify_edge_processes
from integrity import BASELINE_MODEL, ROOT, snapshot, stage_model
from unit_results import classify_unit_tests


DIRECTORY = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'deploy/nginx'))
from tls_volume import TLSError, Volume

COUNTS = ('PASS', 'FAIL', 'BLOCKED', 'SKIPPED')
READY_SECONDS = 20


def argument_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--docker', default='docker')
    parser.add_argument('--context', help='Docker context backed by a local named pipe or Unix socket')
    sub = parser.add_subparsers(dest='operation', required=True)
    run = sub.add_parser('run', help='Create, run, and stop a fresh synthetic stack')
    run.add_argument('--mode', choices=('manual', 'automatic'), default='manual')
    run.add_argument('--api-image', default='parkinson-api:mvp')
    run.add_argument('--ml-image', default='parkinson-ml:mvp')
    run.add_argument('--edge-image', default='parkinson-nginx:mvp')
    run.add_argument('--postgres-image', default='postgres:16.16')
    run.add_argument('--http-port', type=int, default=19080)
    run.add_argument('--https-port', type=int, default=19443)
    run.add_argument('--git', default='git')
    run.add_argument('--edge-id', help='Require this exact local NGINX image ID')
    run.add_argument('--edge-check-only', action='store_true', help='Run isolated TLS and process gate only')
    run.add_argument('--node', default='node')
    run.add_argument('--api-role', choices=('bootstrap', 'application'), default='bootstrap')
    run.add_argument('--model-sha256', default=BASELINE_MODEL, help='Independently reviewed SHA-256 for the committed model')
    run.add_argument('--browser', metavar='CHROMIUM', help='Browser executable or auto for discovery on PATH')
    run.add_argument('--expire-challenge', action='store_true')
    run.add_argument('--unit-tests', action='store_true', help='Run existing API unit tests in the local test API image')
    run.add_argument('--strict', action='store_true')
    run.add_argument('--config-only', action='store_true', help='Validate resolved Compose config without creating resources')
    run.add_argument('--output', type=Path, default=DIRECTORY / 'results')
    cleanup = run.add_mutually_exclusive_group()
    cleanup.add_argument('--remove', dest='remove', action='store_true',
                         help='Remove this run’s stopped containers, networks and volumes')
    cleanup.add_argument('--retain', dest='remove', action='store_false',
                         help='Keep this run’s stopped Docker resources for diagnostics (default)')
    run.set_defaults(remove=False)
    for action in ('stop', 'cleanup'):
        owned = sub.add_parser(action, help=f'{action.capitalize()} one generated integration project')
        owned.add_argument('project')
    return parser


def allocate_fixtures(args, project, staging):
    variables = {
        'TEST_PROJECT': project, 'TEST_FILES': staging.as_posix(),
        'TEST_BOOTSTRAP_USER': 'it_bootstrap', 'TEST_DB_NAME': 'it_' + project[-24:],
        'TEST_FIELD_KEY': base64.b64encode(secrets.token_bytes(32)).decode(),
        'TEST_API_IMAGE': args.api_image, 'TEST_EDGE_IMAGE': args.edge_image, 'TEST_ML_IMAGE': args.ml_image,
        'TEST_POSTGRES_IMAGE': args.postgres_image,
        'TEST_HTTP_PORT': str(args.http_port), 'TEST_HTTPS_PORT': str(args.https_port),
        'TEST_QUEUE_MODE': args.mode, 'TEST_WAIT_MFA_EXPIRY': str(args.expire_challenge).lower(),
        'TEST_MODEL_SHA256': args.model_sha256,
        'TEST_TLS_CERT': str(staging / 'tls/server.crt'),
    }
    for key in ('DB', 'REPLICATION', 'APP_DB', 'ADMIN', 'DOCTOR_A', 'DOCTOR_B'):
        variables[f'TEST_{key}_PASSWORD'] = secrets.token_hex(24)
    bootstrap = args.api_role == 'bootstrap'
    db_user = variables['TEST_BOOTSTRAP_USER'] if bootstrap else 'it_application'
    password = variables['TEST_DB_PASSWORD' if bootstrap else 'TEST_APP_DB_PASSWORD']
    variables['TEST_DATABASE_URL'] = f'postgresql://{db_user}:{password}@postgres:5432/{variables["TEST_DB_NAME"]}'
    marker = secrets.token_hex(32)
    for name in ('db-init', 'models', 'tls'):
        (staging / name).mkdir()
    (staging / 'empty.env').touch()
    stage_model(args.git, args.model_sha256, staging / 'models/pipeline.joblib')
    init = staging / 'db-init/00-create-replicator.sh'
    for target, source in (
        (init, 'deploy/postgres/primary/00-create-replicator.sh'),
        (staging / 'test-entrypoint.sh', 'deploy/postgres/replica/docker-entrypoint-replica.sh'),
    ):
        target.write_bytes((ROOT / source).read_bytes().replace(b'\r\n', b'\n'))
        target.chmod(0o644)
    (staging / 'db-init/01-fixture.sql').write_text(f"""
CREATE ROLE it_application LOGIN PASSWORD '{variables['TEST_APP_DB_PASSWORD']}';
CREATE SCHEMA integration_fixture;
CREATE TABLE integration_fixture.run (project text PRIMARY KEY, marker text NOT NULL, used boolean NOT NULL);
INSERT INTO integration_fixture.run VALUES ('{project}', '{marker}', false);
GRANT USAGE ON SCHEMA public, integration_fixture TO it_application;
GRANT SELECT, UPDATE (used) ON integration_fixture.run TO it_application;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO it_application;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO it_application;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO it_application;
""", encoding='ascii')
    source = (ROOT / 'deploy/nginx/nginx.conf').read_text(encoding='utf-8-sig')
    redirect = 'return 301 https://$host$request_uri;'
    require(source.count(redirect) == 1, 'Expected one project NGINX redirect to adapt to the test port')
    (staging / 'nginx.conf').write_text(
        source.replace(redirect, f'return 301 https://127.0.0.1:{args.https_port}$request_uri;'), encoding='utf-8',
    )
    return variables, marker


def healthy_https(variables):
    tls = ssl.create_default_context(cafile=variables['TEST_TLS_CERT'])
    deadline = time.monotonic() + READY_SECONDS
    while True:
        connection = http.client.HTTPSConnection('127.0.0.1', int(variables['TEST_HTTPS_PORT']), context=tls, timeout=2)
        try:
            connection.connect()
            expected = ssl.PEM_cert_to_DER_cert(Path(variables['TEST_TLS_CERT']).read_text('ascii'))
            require(connection.sock.getpeercert(binary_form=True) == expected, 'Unexpected served certificate')
            connection.request('GET', '/api/health')
            response = connection.getresponse()
            response.read()
            require(response.status == 200, 'Unexpected synthetic HTTPS health status')
            return
        except ssl.SSLError:
            raise EnvironmentError('Loopback HTTPS verification failed') from None
        except (OSError, http.client.HTTPException):
            if time.monotonic() >= deadline:
                raise EnvironmentError('Verified loopback HTTPS unavailable') from None
            time.sleep(0.35)
        finally:
            connection.close()


def verify_ml_network(stack):
    route = stack.exec('ml', 'cat', '/proc/net/route', '/proc/net/ipv6_route', name='Check ML route table')
    require(not re.search(r'^\S+\s+00000000\s+', route, re.MULTILINE) and
            not any(not line.endswith(' lo') and not line.endswith('\tlo')
                    for line in route.splitlines() if line.startswith('0' * 32 + ' 00 ')),
            'ML container has a default route outside the test backend')


def check_logs(stack, variables, results, add):
    tokens = re.compile(r'(?:session=\w{24,}|"(?:challengeToken|pendingToken|pending_token)"\s*:\s*"\S{20,}|otpauth://)', re.I)
    sensitive = [NAME, NOTE]
    sensitive.extend(value for key, value in variables.items() if key.endswith('_PASSWORD') or key == 'TEST_FIELD_KEY')
    leaks = {}
    for service in SERVICES:
        lines = stack.docker('logs', stack.ids[service], combine=True).splitlines()
        leaks[service] = sum(any(sample in line for sample in sensitive) or bool(tokens.search(line)) for line in lines)
        if service == 'nginx':
            rate = next(row for row in results if row['id'] == 'S-12')
            limited = sum('limiting requests' in line and 'zone "login"' in line and 'GET /api/auth/login ' in line
                          for line in lines)
            rate['evidence']['edge_rejections'] = limited
            if rate['status'] == 'PASS' and not limited:
                rate['status'] = 'BLOCKED'
                rate['evidence']['reason'] = 'No matching edge log to attribute the rejection to the limiter'
    add('D-07', 'security', status(not any(leaks.values())), {'matching_lines': leaks})


def apply_schema(stack, variables):
    """Run migrate-and-grant as the bootstrap DB role (I-02). API CMD is node-only."""
    bootstrap_url = (
        f'postgresql://{variables["TEST_BOOTSTRAP_USER"]}:{variables["TEST_DB_PASSWORD"]}'
        f'@postgres:5432/{variables["TEST_DB_NAME"]}'
    )
    stack.compose(
        'run', '--rm', '--no-deps',
        '-e', f'DATABASE_URL={bootstrap_url}',
        '-e', 'APP_DB_USER=it_application',
        '-e', f'APP_DB_PASSWORD={variables["TEST_APP_DB_PASSWORD"]}',
        'api', 'node', 'migrate-and-grant.mjs',
        timeout=120,
    )


def run_checks(stack, args, variables, marker, results, add):
    apply_schema(stack, variables)
    fixture = json.dumps({'project': stack.project, 'marker': marker, 'password': variables['TEST_ADMIN_PASSWORD']})
    bootstrap = (DIRECTORY / 'bootstrap-admin.mjs').read_text(encoding='utf-8')
    stack.exec('api', 'node', '--input-type=module', '-', data='globalThis.integrationFixture = ' + fixture + ';\n' + bootstrap,
               name='Bootstrap dedicated administrator')
    if args.unit_tests:
        try:
            unit = stack.exec('api', 'npm', 'test', name='Existing API unit tests', timeout=90, allowed=None, result=True)
            verdict, diagnostics = classify_unit_tests(unit.returncode, unit.stdout)
            add('U-01', 'functional', verdict, diagnostics)
        except EnvironmentError:
            add('U-01', 'functional', 'BLOCKED', {'cause': 'environment', 'reason': 'Existing API unit tests unavailable'})
    if args.browser:
        browser = args.browser
        if browser == 'auto':
            browser = next((path for name in ('chromium', 'chromium-browser', 'google-chrome', 'chrome', 'msedge')
                            if (path := shutil.which(name))), '')
        try:
            output = run_browser_session([args.node, str(DIRECTORY / 'browser.mjs')],
                                         env={**stack.env, 'TEST_CHROMIUM': browser})
            results.append(json.loads(output))
        except EnvironmentError as error:
            add('B-01', 'functional', 'BLOCKED', {'cause': 'environment', 'reason': str(error)})
        except ValueError:
            add('B-01', 'functional', 'BLOCKED', {'cause': 'suite', 'reason': 'Invalid Chromium worker result'})
    else:
        add('B-01', 'functional', 'SKIPPED', {'reason': 'Chromium smoke test not selected'})
    audit_command = [*stack.docker_base, 'exec', '-i', stack.ids['postgres'], *PSQL]
    output = command([sys.executable, '-I', '-B', str(DIRECTORY / 'suite.py')], env=stack.env, data=json.dumps(audit_command),
                     timeout=520 if args.expire_challenge else 170, allowed=(0, 1), name='Loopback HTTP suite')
    response = json.loads(output)
    results.extend(response['tests'])
    observe(stack, DIRECTORY, response, args.mode, add)
    check_logs(stack, variables, results, add)
    lifecycle = stack.ordinary_api_stop()
    add('X-05', 'functional', status(not lifecycle['running_after_grace'] and lifecycle['exit_code'] == 0), lifecycle)


def run(args):
    require(re.fullmatch(r'[0-9a-f]{64}', args.model_sha256), 'Expected a lowercase reviewed SHA-256 digest')
    require(all(1024 <= port <= 65535 for port in (args.http_port, args.https_port)) and
            args.http_port != args.https_port, 'Choose two different unprivileged ports')
    require(not (args.edge_check_only and (args.config_only or args.browser or args.unit_tests)),
            'The separate TLS gate cannot replace selected regression tests')
    output_path = args.output.resolve()
    require(not output_path.is_relative_to(ROOT) or output_path.is_relative_to(DIRECTORY / 'results'),
            'Place report output outside the checkout or under tests/integration/results')
    project = 'parkinson-it-' + secrets.token_hex(12)
    results = []
    report = {'project': project, 'mode': args.mode, 'api_role': args.api_role,
              'model_sha256': args.model_sha256, 'checks': results}
    before = None
    stack = None
    aborted = False

    def add(test_id, group, state, evidence):
        results.append({'id': test_id, 'group': group, 'status': state, 'evidence': evidence})

    with tempfile.TemporaryDirectory(prefix=project + '-') as temporary:
        staging = Path(temporary).resolve()
        try:
            before = snapshot(args.git)
            report['checkout'] = before
            variables, marker = allocate_fixtures(args, project, staging)
            stack = Stack(args.docker, args.context, project, DIRECTORY, staging, variables)
            images = stack.resolved(staging, args.http_port, args.https_port)
            add('I-00', 'security', 'PASS', {'resolved_service_inventory': list(images),
                                             'publish_host': '127.0.0.1', 'host_ports': [args.http_port, args.https_port]})
            if not args.config_only:
                for port in (args.http_port, args.https_port):
                    with socket.socket() as test_socket:
                        test_socket.bind(('127.0.0.1', port))
                if args.edge_id:
                    require(stack.inspect('image', images['nginx'])['Id'] == args.edge_id, 'Unexpected edge image')
                stack.tls = Volume(stack.docker, project + '_tls', project)
                report['tls'] = stack.tls.create(Path(variables['TEST_TLS_CERT']))
                report['containers'] = stack.create(images)
                require(not args.edge_id or stack.images['nginx']['id'] == args.edge_id, 'Edge identity changed')
                require(stack.tls.consumers() == [stack.ids['nginx']], 'Unexpected TLS consumer')
                report['images'] = stack.images
                stack.compose('start', '--wait', '--wait-timeout', '105', timeout=130)
                report['edge_runtime'] = verify_edge_processes(stack.exec)
                healthy_https(variables)
                report['edge_runtime']['served_certificate_match'] = True
                verify_ml_network(stack)
                add('I-01', 'security', 'PASS', {'default_route_in_ml': False, 'verified_tls': True})
                if not args.edge_check_only:
                    run_checks(stack, args, variables, marker, results, add)
        except (TLSError, EnvironmentError, OSError, subprocess.SubprocessError, KeyboardInterrupt) as error:
            aborted = True
            reason = str(error) if isinstance(error, (EnvironmentError, TLSError)) else type(error).__name__
            add('X-01', 'environment', 'BLOCKED', {'reason': reason})
        except (ValueError, KeyError, TypeError, IndexError) as error:
            aborted = True
            add('X-01', 'suite', 'BLOCKED', {'reason': type(error).__name__})
        finally:
            if stack and stack.tls and not stack.owns_project and 'tls' in report:
                try:
                    stack.tls.remove(report['tls']['receipt'])
                except (EnvironmentError, TLSError):
                    aborted = True
                    add('X-02', 'environment', 'BLOCKED', {'reason': 'TLS cleanup incomplete'})
            if stack and stack.owns_project:
                try:
                    report['resources'] = stack.stop()
                    if args.remove:
                        stack.remove()
                        report['resources_removed'] = True
                    add('X-02', 'environment', 'PASS', {'stopped': True, 'removed': args.remove})
                except (TLSError, EnvironmentError, ValueError, KeyError) as error:
                    aborted = True
                    reason = str(error) if isinstance(error, (EnvironmentError, TLSError)) else type(error).__name__
                    add('X-02', 'environment', 'BLOCKED', {'reason': reason})
            if before is not None:
                try:
                    add('X-03', 'environment', status(before == snapshot(args.git)), {})
                except (OSError, subprocess.SubprocessError):
                    aborted = True
                    add('X-03', 'environment', 'BLOCKED', {'reason': 'Final checkout snapshot unavailable'})
    counts = Counter(item['status'] for item in results)
    report['counts'] = {key: counts[key] for key in COUNTS}
    report['exit_code'] = 2 if aborted else int(args.strict and (counts['FAIL'] or counts['BLOCKED']) > 0)
    report_dir = output_path / project
    report_dir.mkdir(exist_ok=False, parents=True)
    (report_dir / 'results.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'project': project, 'counts': report['counts'], 'exit_code': report['exit_code']}))
    return report['exit_code']


def main():
    args = argument_parser().parse_args()
    try:
        if args.operation == 'run':
            return run(args)
        stack = Stack(args.docker, args.context, args.project, DIRECTORY)
        stopped = stack.stop()
        if args.operation == 'cleanup':
            stack.remove()
        print(json.dumps({'project': args.project, 'operation': args.operation, 'stopped': stopped}))
        return 0
    except (TLSError, EnvironmentError, OSError, ValueError) as error:
        print(str(error) if isinstance(error, (EnvironmentError, TLSError)) else type(error).__name__, file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
