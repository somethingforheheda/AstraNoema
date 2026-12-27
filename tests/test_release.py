"""Release artifacts must be complete, reproducible and free of local data."""
import io
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import unittest
from unittest.mock import patch
from tempfile import TemporaryDirectory
import zipfile

import boundless
import notebook_api
from ops.package import bundle, manifest
from ops.standalone import generate


class TestRelease(unittest.TestCase):
    def test_rust_verification_inputs_are_source_only(self):
        required={
            'rust/Cargo.toml', 'rust/Cargo.lock',
            'tests/containers_check.py', 'tests/team/test_proposal_contract.py',
            'tests/team/test_restore_roundtrip.py', 'tests/team/restore.test.mjs',
            'Dockerfile.team', 'Dockerfile.team.dockerignore', 'compose.team.yaml',
            'ops/team-container.sh', 'docs/team-container.md', 'tests/test_team_container.py',
            '.github/workflows/ci.yml', 'docs/benchmarks.md', 'tests/team/test_schedule_contract.py',
            'rust/boundless-team/src/agent.rs', 'rust/boundless-team/src/agent_guard.rs',
            'rust/boundless-team/src/agent_bridge.rs', 'rust/boundless-team/src/agent_history.rs',
            'client/chat-sources.ts', 'client/chat-requests.ts', 'client/chat-session.ts', 'tests/team/chat.test.mjs',
            'rust/boundless-core/tests/merge_regression.rs',
            'rust/boundless-team/Cargo.toml', 'rust/boundless-team/src/main.rs',
            'rust/boundless-team/src/column_guard_tests.rs', 'rust/boundless-team/src/agent_tests.rs',
            'web/archive.ts', 'web/backup.ts', 'web/transfer-checks.ts',
            'client/sync-contract.ts', 'tests/parity/sync-contract.mjs', 'tests/parity/backup-import.mjs', 'tests/state-behavior.test.js',
            'tests/team/test_agent_handoff.py', 'tests/team/test_http_consistency.py',
            'tests/team/test_workspace_jobs.py', 'tests/team/test_workspace_usage.py',
            'tests/team/test_concurrent_order.py', 'tests/team/tasks.test.mjs',
            'tests/transfer-compat.test.js', 'tests/transfer-compat.test.ts',
            'tests/transfer.test.js', 'tests/transfer.test.ts',
            'tests/transfer-boundary.test.js', 'tests/transfer-boundary.test.ts',
            'bench/run-bench.ts', 'bench/dataset.ts', 'bench/team-interactions.mjs',
            'rust/boundless-team/src/schema.sql', 'rust/boundless-team/src/tools.json',
            'team/worker.py', 'tests/rust_team_compat.py', 'tests/rust_team_check.py',
            'client/team-cache.ts', 'tests/team/cache.test.mjs', 'tests/team/test_parity_harness.py',
            'tests/parity/__init__.py', 'tests/parity/client.py', 'tests/parity/run_parity.py',
            'tests/parity/stage1_core_auth_api.py', 'tests/parity/stage2_realtime_share_mcp.py',
            'tests/parity/stage3_ai_service.py', 'tests/parity/stage4_load_benchmark.py',
            'tests/parity/browser.mjs', 'tests/parity/bench_frontend.mjs', 'tests/parity/verify_cache_and_sidebar.mjs',
            'tests/team/rust_wire.py', 'lab/team_process.py', 'docs/rust-team.md',
            'rust/boundless-formula/examples/diff_eval.rs',
            'tests/formula_parity_check.mjs', 'tests/rust_core_check.py',
        }
        self.assertEqual(required.difference(dict(manifest())),set())
        self.assertEqual(required.intersection(dict(manifest(runtime=True))),set())

    def test_source_archives_match(self):
        source={'boundless-notes/'+name:data for name,data in manifest()}
        binary=bundle(as_zip=True)
        self.assertEqual(binary,bundle(as_zip=True))
        with zipfile.ZipFile(io.BytesIO(binary)) as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual({name:archive.read(name) for name in archive.namelist()},source)
        with tarfile.open(fileobj=io.BytesIO(bundle()),mode='r:gz') as tar:
            self.assertEqual({member.name:tar.extractfile(member).read() for member in tar},source)
        for filename in source:
            rel=Path(filename)
            self.assertNotIn('.local',rel.parts)
            self.assertNotIn('data',rel.parts)
            self.assertNotIn('dist',rel.parts)
            self.assertNotIn(rel.suffix,{'.pyc','.command','.log','.sqlite','.sqlite3','.ink','.key','.pem','.part'})

    def test_team_build_from_source_archive(self):
        # A checkout can compile with files that are missing from the source bundle.
        deps = Path(__file__).resolve().parents[1] / 'node_modules'
        if not (deps / '.bin/tsc').is_file() or not shutil.which('npm'):
            self.skipTest('Team build requires npm ci')
        with TemporaryDirectory() as tmp:
            with zipfile.ZipFile(io.BytesIO(bundle(as_zip=True))) as archive:
                archive.extractall(tmp)
            root = Path(tmp) / 'boundless-notes'
            (root / 'node_modules').symlink_to(deps.resolve(), target_is_directory=True)
            for build in ('build:engine', 'build:team'):
                result = subprocess.run(['npm', 'run', build], cwd=root, text=True,
                                        capture_output=True, timeout=180)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            static = root / 'team/static'
            self.assertTrue((static / 'team.js').stat().st_size)
            spec = json.loads((static / 'chunks.json').read_text())
            parts = set(spec['files'])
            self.assertEqual(len(parts), len(spec['files']))
            self.assertTrue(0 < len(parts) <= 64)
            self.assertTrue(set(spec['preload']) < parts)
            self.assertEqual(parts, {file.name for file in static.glob('bl-*.js')})
            referenced = set()
            for file in ['team.js', 'math.js', *parts]:
                text = (static / file).read_text()
                self.assertNotIn('__BOUNDLESS_EDITOR_PARTS__', text)
                self.assertNotIn('__BL_SEARCH_MODULE__', text)
                referenced.update(re.findall(r'bl-[A-Z0-9]{8}\.js', text))
            self.assertEqual(referenced, parts)

    def test_unlisted_files_stay_private(self):
        expected=dict(manifest())
        with TemporaryDirectory() as temp:
            root=Path(temp)
            for name,body in expected.items():
                (root/name).parent.mkdir(exist_ok=True,parents=True)
                (root/name).write_bytes(body)
            for name in ['docs/private.md','public/local.js','tests/secret.py','sample.sqlite3']:
                (root/name).write_text('local-only')
            with patch('ops.package.ROOT',root.resolve()):
                self.assertEqual(dict(manifest()),expected)
                self.assertNotIn('public/local.js',dict(manifest(runtime=True)))

    def test_runtime_and_static_file(self):
        runtime=dict(manifest(runtime=True))
        for key in ['server.py','notebook_api.py','ops/standalone.py','ops/__init__.py',
                    'public/index.html','public/app.js','public/boundless.svg','public/favicon.ico','public/apple-touch-icon.png','LICENSE']:
            self.assertIn(key,runtime)
        self.assertFalse(any(k.startswith(('tests/','docs/')) for k in runtime))
        self.assertEqual(bundle(runtime=True),bundle(runtime=True))
        with tarfile.open(fileobj=io.BytesIO(bundle(runtime=True)),mode='r:gz') as tar:
            self.assertEqual({member.name:tar.extractfile(member).read() for member in tar},runtime)
        html=generate()
        self.assertIn('Content-Security-Policy',html)
        for mime in ('image/svg+xml','image/x-icon','image/png'):
            self.assertIn('href="data:'+mime+';base64,',html)
        self.assertNotIn('href="/boundless.svg',html)
        self.assertIn('src="data:image/svg+xml;base64,',html)
        self.assertNotRegex(html,r'<script\s+src=|<link rel="stylesheet"')
        self.assertIn('"mode": "browser"',html)
        self.assertNotIn('"mode": "private"',html)

    def test_documentation_and_tool_schema(self):
        source=dict(manifest())
        self.assertEqual(json.loads(source['docs/openapi.json']),notebook_api.openapi())
        self.assertEqual(json.loads(source['package.json'])['version'],boundless.VERSION)
        agents=source['docs/agents.md'].decode()
        for tool in notebook_api.SPEC:
            self.assertIn('`'+tool+'`',agents)
        for name,data in source.items():
            if not name.endswith('.md'):
                continue
            text=data.decode()
            for snippet in re.findall(r'```json\n(.*?)\n```',text,re.S):
                parsed=json.loads(snippet)
                if 'operations' in parsed:
                    notebook_api.check_schema(parsed,notebook_api.TOOL_MAP['batch']['inputSchema'])
            for target in re.findall(r'\]\(([^) ]+)\)',text):
                if target.startswith(('https:','http:','#')):
                    continue
                from posixpath import normpath
                path=normpath((Path(name).parent/target.split('#')[0]).as_posix())
                self.assertIn(path,source,name+' references a missing document: '+path)


if __name__=='__main__':
    unittest.main()
