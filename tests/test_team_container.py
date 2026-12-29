"""Daemon-free checks for the isolated Team image and its entrypoint."""
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class TeamContainerConfig(unittest.TestCase):
    def test_context_only_includes_build_inputs(self):
        rules = [line for line in (ROOT / 'Dockerfile.team.dockerignore').read_text().splitlines()
                 if line and not line.startswith('#')]
        self.assertEqual(rules[0], '**')
        files = set()
        for rule in rules[1:]:
            self.assertTrue(rule.startswith('!') and '**' not in rule)
            paths = list(ROOT.glob(rule[1:]))
            self.assertTrue(paths and all(p.is_file() for p in paths), rule)
            files.update(p.relative_to(ROOT).as_posix() for p in paths)
        for name in ['rust/Cargo.lock', 'rust/boundless-team/src/schema.sql', 'rust/boundless-team/src/tools.json',
                     'rust/boundless-team/src/general_access.sql', 'rust/boundless-team/src/site_registry.sql',
                     'workers/asset-worker.ts', 'tsconfig.media.json',
                     'client/entry.ts', 'engine/query.ts', 'ops/web-build.ts', 'ops/team-container.sh',
                     'team/worker.py', 'server.py', 'ops/standalone.py', 'requirements-team.txt']:
            self.assertIn(name, files)
        from ops.package import PDF_VENDOR, RUST_CORE, TEAM, TYPST_VENDOR

        self.assertEqual({name for name in files if name.startswith('client/vendor/pdf/')},
                         {'client/vendor/pdf/' + name for name in PDF_VENDOR})
        self.assertEqual({name for name in files if name.startswith('client/vendor/typst/')},
                         {'client/vendor/typst/' + name for name in TYPST_VENDOR})

        # The native binary embeds its migrations and error pages at build time.
        # Derive these inputs from the release inventory so new files cannot be lost.
        embedded = {'rust/' + n for n in RUST_CORE if n.startswith('boundless-team/src/') and not n.endswith('.rs')}
        self.assertTrue(embedded <= files, sorted(embedded - files))

        # The AI sidecar excludes the administrative and server CLI entrypoints.
        worker = set(TEAM) - {'__main__.py', 'maintenance.py'}
        self.assertEqual({name for name in files if name.startswith('team/')},
                         {'team/' + name for name in worker})
        self.assertEqual({name for name in files if name.endswith('.js')}, {'public/diagram-worker.js'})
        for name in files:
            self.assertFalse(name.startswith(('tests/', 'docs/', 'data/', 'rust/target/', 'team/static/')), name)
            self.assertNotIn(Path(name).suffix, {'.sqlite3', '.key', '.env', '.pyc'})
        self.assertFalse(any('*.py' in rule for rule in rules))

    @unittest.skipUnless(shutil.which('docker'), 'Docker Compose CLI required')
    def test_compose_targets_share_only_the_team_volume(self):
        for target, port in [('team', 29664), ('team-ai', 30700)]:
            env = {k: os.environ[k] for k in ('PATH', 'HOME', 'DOCKER_CONFIG') if k in os.environ}
            if target == 'team-ai':
                env.update(BOUNDLESS_TEAM_TARGET=target, BOUNDLESS_TEAM_PORT=str(port))
            cmd = ['docker', 'compose', '--env-file', os.devnull, '-f', 'compose.team.yaml', 'config', '--format', 'json']
            result = subprocess.run(cmd, env=env, cwd=ROOT, capture_output=True, text=True, timeout=20)
            if result.returncode and 'compose' in result.stderr and 'not a docker command' in result.stderr:
                self.skipTest('Docker Compose CLI required')
            self.assertEqual(result.returncode, 0, result.stderr)
            config = json.loads(result.stdout)
            self.assertEqual(set(config['services']), {'team'})
            self.assertEqual(config['volumes']['team-data']['name'], 'boundless-team_team-data')
            service = config['services']['team']
            self.assertEqual(service['build']['dockerfile'], 'Dockerfile.team')
            self.assertEqual(service['build']['target'], target)
            self.assertNotIn('network_mode', service)
            endpoint, = service['ports']
            self.assertEqual((endpoint['host_ip'], endpoint['target'], int(endpoint['published'])),
                             ('127.0.0.1', port, port))
            self.assertEqual(service['environment']['BOUNDLESS_TEAM_PORT'], str(port))
            self.assertTrue(service['read_only'])
            self.assertEqual(service['user'], '65532:65532')
            volume, = service['volumes']
            self.assertEqual((volume['type'], volume['source'], volume['target']),
                             ('volume', 'team-data', '/var/lib/boundless-team'))


@unittest.skipUnless(os.name == 'posix' and shutil.which('bash'), 'Bash required')
class TeamContainerEntry(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.volume = self.base / 'volume'
        self.volume.mkdir()
        source = (ROOT / 'ops/team-container.sh').read_text()
        self.entry = self.base / 'entry'
        self.entry.write_text(source.replace('volume=/var/lib/boundless-team', 'volume="$PWD/volume"')
                              .replace('root=/srv/boundless', 'root="$PWD"')
                              .replace('/tmp/bl-team-*', '"$PWD"/bl-team-*'))
        self.env = {'PATH': str(self.base) + os.pathsep + os.environ['PATH']}
        self.mock('mountpoint', 'test "$2" = "$PWD/volume"')
        self.mock('flock', 'test "$2" = 9')
        self.mock('boundless-team', 'printf "%s\\n" "$@"')

    def mock(self, name, body):
        path = self.base / name
        path.write_text('#!/bin/bash\nset -eu\n' + body + '\n')
        path.chmod(0o755)

    def call(self, *args, **env):
        return subprocess.run(['bash', str(self.entry), *args], env={**self.env, **env}, cwd=self.base,
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=5)

    def test_rejects_uninitialized_or_unexpected_volumes(self):
        for args in [('init',), ('serve',), ('--lab',), ('serve', '--data', '/tmp/wrong')]:
            self.assertNotEqual(self.call(*args).returncode, 0)
        self.assertEqual(list(self.volume.iterdir()), [])
        marker = self.volume / '.existing'
        marker.write_bytes(b'keep')
        self.assertIn('空卷', self.call('init').stderr)
        self.assertEqual(marker.read_bytes(), b'keep')
        self.mock('mountpoint', 'exit 1')
        self.assertIn('挂载', self.call('serve').stderr)

    def test_serve_preserves_paths_and_optional_worker(self):
        workspace = self.volume / 'workspace'
        (workspace / 'files').mkdir(parents=True)
        (workspace / 'team.sqlite3').write_bytes(b'fixture')
        self.assertNotEqual(self.call().returncode, 0)
        (workspace / 'files/notebook.sqlite3').write_bytes(b'fixture')
        basic = self.call('serve')
        self.assertEqual(basic.returncode, 0, basic.stderr)
        args = basic.stdout.splitlines()
        self.assertEqual(args, ['--root', str(self.base), '--data', str(workspace),
                                '--web-port', '29664', '--container-web'])
        (self.base / 'team').mkdir()
        (self.base / 'team/worker.py').touch()
        secure = self.call('serve', BOUNDLESS_TEAM_ORIGIN='https://notes.example.org')
        self.assertEqual(secure.stdout.splitlines(), args + ['--origin', 'https://notes.example.org',
                         '--cli-port', '29663', '--ai-python', '/usr/local/bin/python3'])
        self.mock('flock', 'exit 1')
        self.assertNotEqual(self.call('serve').returncode, 0)

    @unittest.skipUnless(shutil.which('jq'), 'jq required')
    def test_health_rejects_pending_or_disconnected_worker(self):
        self.mock('curl', 'printf "%s" "$MODE"')
        data = dict(ready=True, team=True, lab=False, claim=False)
        self.assertEqual(self.call('health', MODE=json.dumps(data)).returncode, 0)
        for key in data:
            changed = {**data, key: not data[key]}
            self.assertNotEqual(self.call('health', MODE=json.dumps(changed)).returncode, 0)
        (self.base / 'team').mkdir()
        (self.base / 'team/worker.py').touch()
        self.assertNotEqual(self.call('health', MODE=json.dumps(data)).returncode, 0)

    @unittest.skipUnless(shutil.which('jq'), 'jq required')
    def test_owner_setup_uses_private_process_and_hidden_tty(self):
        import pty
        self.mock('boundless-team', """
trap 'exit 0' TERM
mkdir "$4/files"
echo sample >"$4/team.sqlite3"
echo sample >"$4/files/notebook.sqlite3"
printf '%s\\n' "$@" > flags
while (( SECONDS < 12 )) && [[ -f flags ]]; do sleep 0.05; done""")
        self.mock('curl', """
test -f flags || exit 1
printf '%s\\n' "$@" >> calls
case "$*" in
    */mode.json)
        ready=false
        if test -f request; then ready=true; fi
        printf '{"team":true,"lab":false,"claim":false,"ready":%s}' "$ready" ;;
    */api/team) cat >request; echo '{"ok":true}' ;;
    *) exit 1 ;;
esac""")
        if sys.platform == 'darwin':
            self.mock('mv', 'test "$1" = -nT && test ! -e "$4" && /bin/mv -n "$3" "$4"')
        password = 'demo-"one\\two-$abc'
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        seen = b''
        with subprocess.Popen(['bash', str(self.entry), 'init'], env=self.env, cwd=self.base,
                              stdin=slave, stdout=slave, stderr=slave) as proc:
            try:
                for prompt, value in [('账号 ', 'demo-user'), ('显示名称 ', 'Demo'),
                                      ('密码（至少 12 个字符） ', password), ('确认密码 ', password)]:
                    while prompt.encode() not in seen:
                        self.assertTrue(select.select([master], [], [], 5)[0], seen)
                        seen += os.read(master, 4096)
                    os.write(master, value.encode() + b'\n')
                status = proc.wait(timeout=15)
                while select.select([master], [], [], 0)[0]:
                    seen += os.read(master, 4096)
            finally:
                if proc.poll() is None:
                    proc.kill()
        self.assertEqual(status, 0, seen)
        self.assertNotIn(password.encode(), seen)
        self.assertNotIn(password, (self.base / 'calls').read_text())
        flags = (self.base / 'flags').read_text()
        self.assertNotIn('--container-web', flags)
        self.assertNotIn('--ai-python', flags)
        self.assertNotIn(password, flags)
        self.assertEqual(json.loads((self.base / 'request').read_text()),
                         dict(action='setup', username='demo-user', name='Demo', password=password))
        self.assertTrue((self.volume / 'workspace').is_dir())
        self.assertNotEqual(self.call('init').returncode, 0)
