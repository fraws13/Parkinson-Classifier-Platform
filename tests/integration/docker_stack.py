"""Provision and inspect Docker resources owned by one dedicated integration run."""

import json
import os
from pathlib import Path
import re
import subprocess
import time


SERVICES = ('postgres', 'postgres-replica', 'ml', 'api', 'nginx')
PROJECT_LABEL = 'com.docker.compose.project'
RUN_LABEL = 'org.parkinson.integration.run'
PROJECT_NAME = re.compile(r'parkinson-it-[a-f0-9]{24}')
STOP_NODE = """
import { readdirSync, readFileSync } from 'node:fs';
const candidates = [];
for (const pid of readdirSync('/proc').filter(value => /^\\d+$/.test(value))) {
  try {
    const [executable, entry] = readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\\0');
    if (executable === 'node' && entry === 'src/server.js') candidates.push(Number(pid));
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
  }
}
if (candidates.length === 1) process.kill(candidates[0], 'SIGTERM');
else process.exitCode = 1;
"""


class EnvironmentError(RuntimeError):
    """A safe, fixed diagnostic message for an integration prerequisite."""


def require(condition, message):
    if not condition:
        raise EnvironmentError(message)


def command(args, *, env=None, data=None, timeout=30, allowed=(0,), combine=False, result=False, name):
    try:
        completed = subprocess.run(
            args, env=env, input=data, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT if combine else subprocess.PIPE,
            encoding='utf-8', errors='replace', timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise EnvironmentError(f'{name} unavailable ({type(error).__name__})') from None
    require(allowed is None or completed.returncode in allowed, f'{name} exited with code {completed.returncode}')
    return completed if result else completed.stdout


def same_path(actual, expected):
    actual = actual.replace('\\', '/')
    expected = expected.replace('\\', '/')
    # Docker Desktop may report Windows bind sources under its Linux mount root.
    mounted = re.fullmatch(r'/(?:run/desktop/mnt/host|host_mnt)/([a-zA-Z])(/.*)', actual)
    if mounted:
        actual = f'{mounted[1]}:{mounted[2]}'
    return actual.casefold() == expected.casefold() if os.name == 'nt' else actual == expected


def check_edge_container(resource, tls_name):
    host = resource['HostConfig']
    expected_tmpfs = {'/tmp': 'rw,noexec,nosuid,nodev,size=32m,uid=101,gid=101,mode=0700'}
    require(resource['Config']['User'] == '101:101' and host['ReadonlyRootfs'] and
            not any(host.get(k) for k in ('Privileged', 'CapAdd', 'GroupAdd', 'Devices', 'VolumesFrom')) and
            host['CapDrop'] == ['ALL'] and host['SecurityOpt'] == ['no-new-privileges=true'] and
            host.get('Tmpfs') == expected_tmpfs, 'NGINX runtime restrictions differ')
    tls = [m for m in host.get('Mounts', []) if m['Target'] == '/etc/nginx/certs']
    require(len(tls) == 1 and tls[0]['Source'] == tls_name and tls[0]['Type'] == 'volume' and
            tls[0]['ReadOnly'] and tls[0]['VolumeOptions'].get('NoCopy') is True,
            'NGINX requires the dedicated read-only no-copy volume')


def verify_edge_processes(execute):
    # Report only fixed kernel fields. Do not collect command lines or environments.
    text = execute('nginx', '/bin/sh', '-ec', r"""
        test "$(cat /tmp/nginx.pid)" = 1
        test "$(stat -c '%u:%g:%a' /tmp)" = 101:101:700
        test "$(stat -c '%u:%g:%a' /etc/nginx/certs)" = 101:101:500
        for file in server.key server.crt; do
            test "$(stat -c '%u:%g:%a' /etc/nginx/certs/$file)" = 101:101:400
        done
        (exec 3</etc/nginx/certs/server.key)
        if (exec 3>>/etc/nginx/certs/server.key) 2>/dev/null; then exit 1; fi
        nginx -t >/dev/null 2>&1
        awk '$5=="/" || $5=="/tmp" || $5=="/etc/nginx/certs" || $5=="/etc/nginx/nginx.conf" {
            print "mount",$5,$6
        }' /proc/self/mountinfo
        for proc in /proc/[0-9]*; do
            [ "$(cat "$proc/comm" 2>/dev/null)" = nginx ] || continue
            awk '/^(Pid|PPid|Uid|Gid|Groups|CapEff|CapBnd|NoNewPrivs):/ {print}' "$proc/status"
        done
    """, name='Verify NGINX processes and TLS mount')
    mounts, processes = {}, []
    for line in text.splitlines():
        if line.startswith('mount '):
            _, target, options = line.split()
            mounts[target] = options.split(',')
        else:
            field, value = line.split(':', 1)
            if field == 'Pid':
                processes.append({})
            processes[-1][field] = value.split()
    require('ro' in mounts['/'] and 'ro' in mounts['/etc/nginx/certs'] and
            'ro' in mounts.get('/etc/nginx/nginx.conf', mounts['/']) and
            {'rw', 'noexec', 'nosuid', 'nodev'} <= set(mounts['/tmp']), 'Unexpected NGINX mount flags')
    require(len(processes) >= 2 and processes[0]['Pid'] == ['1'] and
            all(p['PPid'] == ['1'] for p in processes[1:]), 'Missing NGINX master or workers')
    for proc in processes:
        require(proc['Uid'] == proc['Gid'] == ['101'] * 4 and set(proc['Groups']) <= {'101'} and
                proc['NoNewPrivs'] == ['1'] and int(proc['CapEff'][0], 16) == int(proc['CapBnd'][0], 16) == 0,
                'Unexpected NGINX process privilege')
    return {'processes': processes, 'mounts': mounts, 'config_valid': True, 'key_read_only': True}


class Stack:
    def __init__(self, docker, context, project, suite_dir, staging=None, variables=None):
        require(PROJECT_NAME.fullmatch(project), 'Expected a generated integration project name')
        self.project = project
        self.ids = {}
        self.owns_project = False
        self.tls = None
        self.env = {key: value for key, value in os.environ.items()
                    if not key.upper().startswith(('COMPOSE_', 'TEST_'))
                    and key.upper() not in ('DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH')}
        if variables:
            self.env.update(variables)
        docker_base = [docker, '--context', context] if context else [docker]
        selected = command([*docker_base, 'context', 'show'], env=self.env, name='Docker context lookup').strip()
        endpoint = command([*docker_base, 'context', 'inspect', selected, '--format', '{{.Endpoints.docker.Host}}'],
                           env=self.env, name='Docker context inspection').strip()
        require(endpoint.startswith(('npipe://', 'unix://')), 'Docker context must use a local socket or named pipe')
        self.docker_base = [docker, '--context', selected]
        self.compose_base = None if staging is None else [
            'compose', '--project-name', project, '--project-directory', str(suite_dir),
            '--env-file', str(staging / 'empty.env'), '-f', str(suite_dir / 'compose.yml'),
        ]

    def docker(self, *args, **kwargs):
        name = kwargs.pop('name', 'Docker ' + ' '.join(args[:2]))
        return command([*self.docker_base, *args], env=self.env, name=name, **kwargs)

    def compose(self, *args, **kwargs):
        return self.docker(*self.compose_base, *args, name='Compose ' + args[0], **kwargs)

    def inspect(self, kind, ref):
        return json.loads(self.docker(kind, 'inspect', ref))[0]

    def resources(self):
        return {
            kind: self.docker(kind, 'ls', *flags, '--filter', f'label={PROJECT_LABEL}={self.project}',
                              '--format', pattern).splitlines()
            for kind, flags, pattern in (
                ('container', ('--all',), '{{.ID}}'),
                ('network', (), '{{.ID}}'),
                ('volume', (), '{{.Name}}'),
            )
        }

    def resolved(self, staging, http_port, https_port):
        config = json.loads(self.compose('config', '--format', 'json'))
        require(config['name'] == self.project and set(config['services']) == set(SERVICES),
                'Unexpected resolved Compose project or service inventory')
        self.ports = {'8080/tcp': [{'HostIp': '127.0.0.1', 'HostPort': str(http_port)}],
                      '8443/tcp': [{'HostIp': '127.0.0.1', 'HostPort': str(https_port)}]}
        self.mounts = {
            'postgres': {'/var/lib/postgresql/data': ('volume', 'primary', False),
                         '/docker-entrypoint-initdb.d': ('bind', str(staging / 'db-init'), True)},
            'postgres-replica': {'/var/lib/postgresql/data': ('volume', 'standby', False),
                                 '/test-entrypoint.sh': ('bind', str(staging / 'test-entrypoint.sh'), True)},
            'ml': {'/app/models': ('bind', str(staging / 'models'), True),
                   '/app/model_registry': ('volume', 'registry', True)},
            'api': {},
            'nginx': {'/etc/nginx/nginx.conf': ('bind', str(staging / 'nginx.conf'), True),
                      '/etc/nginx/certs': ('volume', 'tls', True)},
        }
        for service, spec in config['services'].items():
            require(not (set(spec) & {'build', 'env_file', 'extends', 'profiles', 'privileged', 'devices',
                                      'pid', 'ipc', 'uts', 'network_mode', 'cap_add', 'container_name'}),
                    'Compose contains an unexpected override')
            require(spec['labels'].get(RUN_LABEL) == self.project, 'Missing test container label')
            expected_nets = {'default', 'edge'} if service == 'nginx' else {'default'}
            require(set(spec['networks']) == expected_nets, 'Unexpected Compose network attachment')
            published = {str(port['target']) + '/' + port['protocol']:
                         [{'HostIp': port['host_ip'], 'HostPort': str(port['published'])}]
                         for port in spec.get('ports', [])}
            require(published == (self.ports if service == 'nginx' else {}), 'Unexpected Compose port publication')
            mounts = {mount['target']: (mount['type'], mount['source'], mount.get('read_only', False))
                      for mount in spec.get('volumes', [])}
            require(mounts.keys() == self.mounts[service].keys(), 'Unexpected Compose mount targets')
            for target, (kind, source, read_only) in self.mounts[service].items():
                actual_kind, actual_source, actual_read_only = mounts[target]
                require(kind == actual_kind and read_only == actual_read_only and same_path(actual_source, source),
                        'Unexpected Compose mount or access mode')
            require(spec.get('image'), 'Each Compose service needs a local image')
        tls = config['volumes'].pop('tls')
        require(tls == {'external': True, 'name': self.project + '_tls'}, 'Unexpected external test volume')
        sources = config['services']['nginx']['volumes']
        require(len(sources) == 2 and any(m['target'] == '/etc/nginx/certs' and
                m.get('volume', {}).get('nocopy') is True for m in sources), 'TLS copy-up must be disabled')
        for kind, expected in (('networks', {'default', 'edge'}), ('volumes', {'primary', 'standby', 'registry'})):
            require(set(config[kind]) == expected, 'Unexpected Compose network or volume inventory')
            for key, resource in config[kind].items():
                require(not resource.get('external') and not resource.get('driver_opts') and
                        resource['name'] == f'{self.project}_{key}' and
                        resource['labels'].get(RUN_LABEL) == self.project, 'Unexpected shared Compose resource')
        require(config['networks']['default'].get('internal') and not config['networks']['edge'].get('internal'),
                'Unexpected internal or edge network setting')
        return {service: spec['image'] for service, spec in config['services'].items()}

    def create(self, images):
        require(not any(self.resources().values()), 'Integration project already has Docker resources')
        self.images = {}
        for service, tag in images.items():
            image = self.inspect('image', tag)
            image_id = image['Id']
            require(re.fullmatch(r'sha256:[a-f0-9]{64}', image_id), 'Unexpected local image ID')
            digests = {item.rsplit('@', 1)[-1] for item in image.get('RepoDigests') or []}
            self.images[service] = {'id': image_id, 'digests': sorted(
                item for item in digests if re.fullmatch(r'sha256:[a-f0-9]{64}', item))}
        self.owns_project = True
        self.compose('create', '--no-build', '--pull', 'never', timeout=120)
        containers = self.resources()['container']
        require(len(containers) == len(SERVICES), 'Unexpected created container inventory')
        runtime = {}
        for container in containers:
            resource = self.inspect('container', container)
            service = self.owner('container', resource)
            require(service not in self.ids and not resource['State']['Running'], 'Unexpected container state')
            self.ids[service] = resource['Id']
            runtime[service] = self.check_runtime(service, resource)
        for kind, names in (('network', ('default', 'edge')), ('volume', ('primary', 'standby', 'registry'))):
            resources = {self.owner(kind, self.inspect(kind, ref)) for ref in self.resources()[kind]}
            require(resources == set(names), 'Unexpected runtime network or volume inventory')
        return runtime

    def check_runtime(self, service, resource):
        host = resource['HostConfig']
        require(resource['Image'] == self.images[service]['id'], 'Created container image changed')
        require(not any(host.get(key) for key in ('Privileged', 'PublishAllPorts', 'CapAdd', 'Devices',
                                                   'DeviceRequests', 'VolumesFrom', 'GroupAdd'))
                and host['PidMode'] == '' and host.get('IpcMode') == 'private' and host.get('UTSMode', '') == '',
                'Unexpected runtime container privileges')
        networks = {f'{self.project}_{name}' for name in (('default', 'edge') if service == 'nginx' else ('default',))}
        require(host['NetworkMode'] in networks and set(resource['NetworkSettings']['Networks']) == networks,
                'Unexpected runtime network attachment')
        require((host['PortBindings'] or {}) == (self.ports if service == 'nginx' else {}),
                'Unexpected runtime host port bindings')
        mount_table = {mount['Destination']: mount for mount in resource['Mounts']}
        require(mount_table.keys() == self.mounts[service].keys(), 'Unexpected runtime mount targets')
        for target, (kind, source, read_only) in self.mounts[service].items():
            mount = mount_table[target]
            actual_source = mount.get('Name') if kind == 'volume' else mount['Source']
            expected_source = f'{self.project}_{source}' if kind == 'volume' else source
            require(mount['Type'] == kind and same_path(actual_source, expected_source) and mount['RW'] != read_only,
                    'Unexpected runtime mount or permissions')
        if service == 'nginx':
            check_edge_container(resource, self.project + '_tls')
        if service == 'ml':
            require(resource['Config']['User'] == '65532:65532' and host['ReadonlyRootfs'] and
                    host['CapDrop'] == ['ALL'] and 'no-new-privileges=true' in host['SecurityOpt'] and
                    host['PidsLimit'] == 64 and host['NanoCpus'] == 10**9 and
                    host['Memory'] == host['MemorySwap'] == 768 * 1024**2 and
                    host['Tmpfs'].get('/tmp') == 'rw,noexec,nosuid,nodev,size=16m,mode=1777' and
                    resource['Config']['Entrypoint'] == ['/bin/sh', '-ec'],
                    'ML sandbox does not match the pre-deserialization policy')
        user = resource['Config']['User']
        return {'networks': sorted(networks), 'mount_targets': sorted(mount_table), 'ports': sorted(host['PortBindings'] or {}),
                'user': user if user in ('', 'root', '65532:65532', 'postgres', 'node', 'nginx', '101:101') else 'other',
                'read_only_root': host['ReadonlyRootfs']}

    def owner(self, kind, resource):
        labels = (resource['Config']['Labels'] if kind == 'container' else resource['Labels']) or {}
        require(labels.get(PROJECT_LABEL) == labels.get(RUN_LABEL) == self.project,
                'Docker resource does not have both integration ownership labels')
        compose_key = 'service' if kind == 'container' else kind
        key = labels.get('com.docker.compose.' + compose_key)
        if kind == 'container':
            require(key in SERVICES and resource['Name'] == f'/{self.project}-{key}-1' and
                    labels.get('com.docker.compose.oneoff', '').lower() == 'false',
                    'Unexpected service identity for integration resource')
        else:
            allowed = {'default', 'edge'} if kind == 'network' else {'primary', 'standby', 'registry'}
            require(key in allowed and resource['Name'] == f'{self.project}_{key}',
                    'Unexpected network or volume identity for integration resource')
            if kind == 'network':
                require(resource['Driver'] == 'bridge' and resource['Internal'] == (key == 'default'),
                        'Unexpected runtime network driver or isolation')
            else:
                require(resource['Driver'] == 'local' and not resource['Options'],
                        'Unexpected runtime volume driver or mount options')
        return key

    def owned_resources(self):
        return {kind: [self.inspect(kind, ref) for ref in refs] for kind, refs in self.resources().items()}

    def inventory(self):
        inspected = self.owned_resources()
        for kind, resources in inspected.items():
            for resource in resources:
                self.owner(kind, resource)
        return inspected

    def exec(self, service, *args, **kwargs):
        return self.docker('exec', '-i', self.ids[service], *args, **kwargs)

    def stopped(self, identifier, duration):
        deadline = time.monotonic() + duration
        while True:
            state = self.inspect('container', identifier)['State']
            if not state['Running'] or time.monotonic() >= deadline:
                return state
            time.sleep(0.35)

    def ordinary_api_stop(self):
        api = self.inspect('container', self.ids['api'])
        self.owner('container', api)
        require(api['State']['Running'], 'API is already stopped before lifecycle test')
        signal = api['Config'].get('StopSignal') or 'SIGTERM'
        self.docker('kill', '--signal', signal, api['Id'], name='Deliver normal API stop signal')
        state = self.stopped(api['Id'], 7)
        return {'running_after_grace': state['Running'],
                'exit_code': None if state['Running'] else state['ExitCode']}

    def stop(self):
        workarounds = []
        containers = {self.owner('container', item): item for item in self.inventory()['container']}
        for service in reversed(SERVICES):
            resource = containers.get(service)
            if not resource or not resource['State']['Running']:
                continue
            identifier = resource['Id']
            if service == 'api':
                try:
                    self.docker('exec', identifier, 'node', '--input-type=module', '-e', STOP_NODE,
                                name='Signal test API process')
                    workarounds.append('direct-node-sigterm')
                    if not self.stopped(identifier, 6)['Running']:
                        continue
                except EnvironmentError:
                    workarounds.append('direct-node-sigterm-unavailable')
            try:
                self.docker('stop', '--time', '12', identifier, name='Stop owned test container')
            except EnvironmentError:
                workarounds.append('stop-retry-needed')
        current = self.inventory()
        require(not any(item['State']['Running'] for item in current['container']), 'Test containers remain running')
        return {
            'containers': {self.owner('container', item): item['State']['Status'] for item in current['container']},
            'networks': sorted(item['Name'] for item in current['network']),
            'volumes': sorted(item['Name'] for item in current['volume']),
            'api_cleanup': workarounds,
        }

    def remove(self):
        current = self.inventory()
        require(not any(item['State']['Running'] for item in current['container']), 'Stop test containers before removal')
        from tls_volume import Volume
        volume = self.tls or Volume(self.docker, self.project + '_tls', self.project)
        if volume.exists():
            receipt = volume.verify_identity()
            owned = [c['Id'] for c in current['container'] if self.owner('container', c) == 'nginx']
            require(volume.consumers() == owned and (owned or self.tls is not None),
                    'Unexpected integration TLS volume or consumers')
        else:
            volume = None
        for kind in ('container', 'network', 'volume'):
            for resource in current[kind]:
                self.docker(kind, 'rm', resource.get('Id') or resource['Name'], name='Remove owned test ' + kind)
        if volume:
            volume.remove(receipt)
        require(not any(self.resources().values()), 'Some test resources were not removed')
