"""Release artifacts must be complete, reproducible and free of local data."""
import io
import json
import re
import shutil
import subprocess
import sys
import tarfile
import unittest
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from posixpath import dirname, join, normpath
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import unquote, urlsplit

import boundless
import notebook_api
from ops.package import bundle, manifest, source_artifacts
from ops.standalone import generate


class DocumentLinks(HTMLParser):
    """Local destinations in the Markdown and embedded HTML used by these guides."""

    def __init__(self, body):
        super().__init__()
        body=re.sub(r'(?ms)^ {0,3}```[^\n]*\n.*?^ {0,3}``` *$', '', body)
        self.anchors=set()
        self.targets=re.findall(r'\]\(([^\s)]+)(?:\s+"[^"]*")?\)', body)
        self.feed(body)
        self.close()
        for title in re.findall(r'(?m)^#{1,6}[ \t]+(.+)$', body):
            title=re.sub(r'<[^>]+>', '', title.strip().lower())
            base=''.join(c for c in title if c.isalnum() or c in ' -_').replace(' ', '-')
            anchor=base
            suffix=0
            while anchor in self.anchors:
                suffix+=1
                anchor=f'{base}-{suffix}'
            self.anchors.add(anchor)

    def handle_starttag(self, tag, attrs):
        for key,value in attrs:
            if not value:
                continue
            if key in ('src','href','poster'):
                self.targets.append(value)
            if key=='id' or (tag=='a' and key=='name'):
                self.anchors.add(value)


def invalid_links(files):
    docs={n:DocumentLinks(data.decode()) for n,data in files.items() if n.endswith('.md')}
    for name,doc in docs.items():
        for raw in doc.targets:
            target=urlsplit(raw)
            if target.scheme in ('https','http','mailto') or target.netloc:
                continue
            key=normpath(join(dirname(name),unquote(target.path))) if target.path else name
            if key not in files or (target.fragment and key in docs and unquote(target.fragment) not in docs[key].anchors):
                yield name,raw


class TestRelease(unittest.TestCase):
    def test_published_document_destinations(self):
        self.assertEqual(list(invalid_links(dict(manifest()))), [])

    def test_links_check_local_anchors_escaped_paths_and_embedded_html(self):
        doc=(
            '# 首页\n[原文](#首页)\n[第二段](docs/演示%20图.md#操作-1)\n'
            '<a href="docs/演示%20图.md#steps">查看</a>\n<video poster="missing.png"></video>\n'
            '[错误](docs/演示%20图.md#拼错)\n<img src="docs/missing.svg">\n'
            '```md\n[示例](example.md)\n```\n'
        )
        files={'README.md':doc.encode(), 'docs/演示 图.md':'<a id="steps"></a>\n## 操作\n## 操作\n'.encode()}
        self.assertEqual(set(invalid_links(files)),{
            ('README.md','missing.png'),('README.md','docs/missing.svg'),
            ('README.md','docs/演示%20图.md#拼错'),
        })

    def test_release_version_consistency(self):
        source=dict(manifest())
        version=boundless.VERSION
        lock=json.loads(source['package-lock.json'])
        self.assertEqual(lock['version'],version)
        self.assertEqual(lock['packages']['']['version'],version)
        self.assertEqual(notebook_api.openapi()['info']['version'],version)
        self.assertEqual(source_artifacts(),[
            f'boundless-notes-{version}.zip', f'boundless-notes-{version}.tar.gz', 'boundless.html',
        ])
        images=re.findall(r'(?m)^\s*image:\s*boundless-notes:([^\s]+)',source['compose.yaml'].decode())
        self.assertEqual(images,[version,version])

    def test_archive_name_uses_only_a_valid_version(self):
        with TemporaryDirectory() as tmp, patch('ops.package.ROOT', Path(tmp).resolve()):
            path=Path(tmp)/'package.json'
            for bad in ('', None, '0.2/other', '../1.2.3', 'v1.2.3', 7):
                path.write_text(json.dumps({'version':bad}))
                with self.assertRaises(ValueError):
                    source_artifacts()
            path.write_text('{"version":"3.2.1-rc.1"}')
            self.assertEqual(source_artifacts()[0],'boundless-notes-3.2.1-rc.1.zip')

    def test_operator_help_via_path_and_module(self):
        root=Path(__file__).resolve().parents[1]
        for name in ('deploy','verify','package'):
            for args in (['-m','ops.'+name],['ops/'+name+'.py']):
                result=subprocess.run([sys.executable,'-B',*args,'--help'],cwd=root,
                                      text=True,capture_output=True,timeout=20)
                self.assertEqual(result.returncode,0,result.stderr)
                self.assertIn('--help',result.stdout)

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
            'rust/boundless-team/src/worker_tests.rs', 'tests/team/test_mcp_writes.py', 'tests/team/test_mcp_history.py',
            'web/archive.ts', 'web/backup.ts', 'web/transfer-checks.ts',
            'client/sync-contract.ts', 'tests/parity/sync-contract.mjs', 'tests/parity/backup-import.mjs', 'tests/state-behavior.test.js',
            'tests/team/test_agent_handoff.py', 'tests/team/test_http_consistency.py',
            'tests/team/test_workspace_jobs.py', 'tests/team/test_workspace_usage.py',
            'tests/team/test_workspace_lifecycle.py',
            'tests/team/test_concurrent_order.py', 'tests/team/tasks.test.mjs',
            'tests/transfer-compat.test.js', 'tests/transfer-compat.test.ts',
            'tests/transfer.test.js', 'tests/transfer.test.ts',
            'tests/transfer-boundary.test.js', 'tests/transfer-boundary.test.ts',
            'bench/run-bench.ts', 'bench/dataset.ts', 'bench/team-interactions.mjs',
            'rust/boundless-team/src/schema.sql', 'rust/boundless-team/src/tools.json',
            'rust/boundless-team/src/general_access.sql', 'tsconfig.media.json', 'workers/asset-worker.ts',
            'tests/typecheck/check.ts', 'tests/typecheck/client.ts', 'tests/typecheck/editor.ts',
            'tests/parity/asset-contract.mjs', 'tests/team/test_asset_stream.py',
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
            self.assertEqual(set(spec), {'files', 'preload'})
            self.assertLessEqual((static / 'chunks.json').stat().st_size, 8192)
            parts = set(spec['files'])
            self.assertEqual(len(parts), len(spec['files']))
            self.assertTrue(0 < len(parts) <= 64)
            self.assertTrue(set(spec['preload']) < parts)
            self.assertEqual(parts, {file.name for file in static.glob('bl-*.js')})
            referenced = set()
            for file in ['team.js', 'math.js', *parts]:
                self.assertTrue(0 < (static / file).stat().st_size <= 8 * 1024 * 1024)
                text = (static / file).read_text()
                self.assertNotIn('__BOUNDLESS_EDITOR_PARTS__', text)
                self.assertNotIn('__BL_SEARCH_MODULE__', text)
                referenced.update(re.findall(r'bl-[A-Z0-9]{8}\.js', text))
            self.assertEqual(referenced, parts)

    def test_typst_worker_is_source_only_and_rebuildable(self):
        from ops.package import TYPST_VENDOR

        expected = {'client/vendor/typst/' + filename for filename in TYPST_VENDOR} | {
            'ops/typst-assets.py', 'client/typst-preview.ts', 'client/typst-worker.ts',
            'client/typst-libs.d.ts', 'tests/parity/typst-preview.mjs', 'tests/team/typst-worker.test.mjs',
        }
        self.assertTrue(expected <= dict(manifest()).keys())
        self.assertFalse(expected & dict(manifest(runtime=True)).keys())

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

    def test_diagram_release_inputs(self):
        source=set(dict(manifest()))
        runtime=set(dict(manifest(runtime=True)))
        build={'ops/diagram/'+name for name in ('package.json','package-lock.json','tsconfig.json','worker.ts','build.mjs')}
        build.update({'web/code-block.ts','web/diagram-renderer.ts'})
        assets={'public/code-block.js','public/diagram-renderer.js','public/diagram-worker.js'}
        self.assertEqual((build|assets)-source,set())
        self.assertEqual(assets-runtime,set())
        self.assertEqual(build&runtime,set())

    def test_single_user_docker_context_includes_public_assets(self):
        root = Path(__file__).resolve().parents[1]
        rules = [r for r in (root / '.dockerignore').read_text().splitlines() if r and not r.startswith('#')]
        self.assertEqual(rules[0], '**')
        included = set()
        for rule in rules[1:]:
            self.assertTrue(rule.startswith('!') and '**' not in rule)
            for f in root.glob(rule[1:]):
                if f.is_file():
                    included.add(f.relative_to(root).as_posix())
        assets = {name for name, _ in manifest(runtime=True) if name.startswith('public/')}
        self.assertEqual(assets - included, set())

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
        self.assertIn("connect-src 'none'",html)
        self.assertEqual(html.count(runtime['public/diagram-worker.js'].decode('utf-8')),1)
        for mime in ('image/svg+xml','image/x-icon','image/png'):
            self.assertIn('href="data:'+mime+';base64,',html)
        self.assertNotIn('href="/boundless.svg',html)
        self.assertIn('src="data:image/svg+xml;base64,',html)
        self.assertNotRegex(html,r'<script\s+src=|<link rel="stylesheet"')
        self.assertIn('"mode": "browser"',html)
        config,_=json.JSONDecoder().raw_decode(html.split('const config=',1)[1])
        self.assertEqual(config['version'],boundless.VERSION)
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


if __name__=='__main__':
    unittest.main()
