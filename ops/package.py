#!/usr/bin/env python3
"""Reproducible allowlisted source releases and runtime bundles. No notes or credentials."""
import argparse
import gzip
import hashlib
import io
import json
import re
from pathlib import Path
import tarfile
import zipfile
if __package__:
    from .standalone import generate, PAGE_FONTS
else:
    from standalone import generate, PAGE_FONTS

ROOT=Path(__file__).resolve().parents[1]
# Keep release inputs explicit, even inside docs and tests.
PUBLIC = """
markdown-inline.js calendar-feed.js calendar-import.js calendar-projection.js calendar-range.js calendar-edit.js month-view.js timeline-row.js font-picker.js page-fonts.js font-licenses.txt
database-rows.js database-cells.js database-table.js editor-structure.js local-edits.js editor-commands.js database-grid-ops.js database-selection.js
app.js archive.js backup.js base.css blocks.js cells.js import-plan.js import-receipt.js collection-schema.js collection-rules.js collections.js code-block.js column-drag.js page-layout.js page-outline.js page-widgets.js database.css database.js database-summary.js diagram-renderer.js diagram-worker.js db-formula.js db-interact.js db-query.js db-virtual.js editor.css editor.js
formula.js history.js icons.js index.html boundless.svg apple-touch-icon.png favicon.ico layouts.js media.js media-preload.js media-lifecycle.js motion.js motion.css migration.js model.js
navigation.js search-rank.js panels.js picker.js properties.js recents.js rich.js seed.js simple.js table-drag.js state.js storage.js
skin.js source-reader.js source-import.js templates.js transfer-checks.js transfer.js ui.js uploads.js view-filters.js views.js
""".split()
PUBLIC.extend(PAGE_FONTS)
DOCS = """
benchmarks.md reading-and-recovery.md team-container.md agents.md remote-mcp.md database-v3.md rust-core.md rust-team.md yjs-sync.md deploy.md guide.md migrate.md openapi.json
assets/boundless-demo.mp4 assets/demo-preview.gif assets/demo-poster.png
assets/shot-workspace.png assets/shot-charts.png assets/shot-slash-chart.png
assets/shot-settings.png assets/shot-ai.png assets/shot-mcp.png
""".split()
TESTS = """
neon.test.js
ambient.d.ts headless.mjs browser-e2e-v3.ts browser-team-v3.ts browser-storage.ts browser-storage.js browser-uploads.ts browser-uploads.js browser-motion.ts browser-motion.js browser_check.py rust_core_check.py rust_team_check.py rust_team_compat.py formula_parity_check.mjs
cells.test.ts cells.test.js client.test.ts client.test.js formula-engine.test.ts formula-engine.test.js formulas.test.ts formulas.test.js
interaction.test.ts interaction.test.js large_upload.py migration.test.ts migration.test.js model.test.ts model.test.js
motion.test.ts motion.test.js panels.test.ts panels.test.js picker.test.ts picker.test.js query-engine.test.ts query-engine.test.js
recents.test.ts recents.test.js stress-consistency.test.ts stress-consistency.test.js uploads.test.ts uploads.test.js state-behavior.test.js storage-indexeddb.mjs transfer.test.ts transfer.test.js transfer-compat.test.ts transfer-compat.test.js transfer-boundary.test.ts transfer-boundary.test.js
view-filters.test.ts view-filters.test.js virtual-engine.test.ts virtual-engine.test.js
containers_check.py test_api.py test_team_container.py test_backup.py test_media_store.py test_release.py test_server.py test_tunnel.py test_web_access.py
""".split()
RUNTIME={'server.py','web_access.py','access.html','access.js','media_store.py','notebook_api.py','boundless.py','ops/__init__.py','ops/linux.py','ops/tunnel.py','ops/backup.py','ops/standalone.py','LICENSE'}
SOURCE={'Dockerfile.team','Dockerfile.team.dockerignore','compose.team.yaml','ops/team-container.sh','ops/font-subsets.py','ops/typst-assets.py',
        '.github/workflows/ci.yml','README.md','README.en.md','BUGS.md','CHANGELOG.md','SECURITY.md','CONTRIBUTING.md','.gitignore',
        '.dockerignore','package.json','Dockerfile','compose.yaml','ops/package.py','ops/deploy.py',
        'ops/verify.py','ops/backup.py','ops/standalone.py','ops/boundless-private.service','ops/boundless-browser.service',
        'ops/boundless-nginx.conf.example','ops/boundless-notes-private.service'}


# The opt-in team service has its own Python and frontend build. Only its source
# is included in a source release. The single-user deployment bundle is unchanged.
TEAM = """
site_registry.py site_accounts.py site_verification.py site_admin.py storage_quota.py storage_audit.py
__init__.py __main__.py skills.py skill_files.py connections.py conflicts.py oauth.py remote_mcp.py shared_agents.py tool_policy.py access.py agent_graph.py agent_model.py agents.py anchors.py ai.py ai_edits.py ai_review.py automation.py chat_trace.py conversation.py core.py extraction.py files.py
http.py worker.py inline_refs.py maintenance.py page_design.py pdf_evidence.py permissions.py portraits.py providers.py retrieval.py retrieval_query.py semantic.py zh_vectors.bin rich.py schema.py sidebar.py social.py
tools.py usage.py workspace.py workspaces.py
""".split()
TEAM_UI = """
teamspace-settings.ts teamspace-settings.css sidebar-space-drop.ts sidebar-collab.ts share-invite.ts share-invite.css share-panel.ts share-panel.css access-guide.ts access-guide.css share-publish.ts
auth-form.ts register.ts site-admin.ts site-admin.css site-data.ts storage-audit.ts site-quota.ts site-route.ts site-users.ts
publish-preview.ts publish-preview.css
asset-session.ts asset-retention.ts asset-policy.ts asset-bridge.ts asset-client.ts asset-preload.ts asset-sources.ts asset-contract.ts asset-db.ts asset-pump.ts asset-http.ts
cache-panel.ts cache-panel-contract.ts cache-panel.css database-style.ts
chat-api.ts chat-feed.ts chat-history.ts chat-input.ts chat-picker.ts chat-plan-actions.ts chat-plan-details.ts chat-plans.ts chat-toolbar.ts
sync-session.ts sync-rebase.ts teamspace-recovery.ts sync-teamspace.ts sync-merge.ts sync-transport.ts live-pool.ts live-worker.ts y-document.ts sync-history.ts
ai-skills.ts skill-model.ts skill-editor.ts skill-order.ts chat-requests.ts chat-session.ts chat-sources.ts cache-session.ts cache-access.ts indexed-db.ts team-cache.ts recovery.ts mount.ts workspace.ts page-queue.ts features.ts lazy-database.ts chat-view.ts chat-drafts.ts search-cache.ts search-positions.ts search-core.ts search-worker.ts search.ts
mcp-setup.ts connections.css connections.ts mcp-approval.ts ai-config.ts ai-settings-state.ts ai-sources.ts agent-ui.ts answer.ts assistant.ts attachments.ts ocr-worker.ts typst-worker.ts typst-preview.ts typst-libs.d.ts pdf-libs.d.ts pdf-render.ts pdf-worker.ts pdf-evidence.ts pdf-reader.ts changes.ts chat.ts composer.ts entry.ts equations.ts inline.ts legacy.d.ts login.ts math.ts
draft.ts draft-model.ts trace.ts mentions.ts agent.css append-preview.ts general-access.ts members.ts member-data.ts page-history.ts net.ts panels.ts page-context.ts portraits.ts portrait-variants.ts portrait-editor.ts portrait.css settings.ts settings.css social-data.ts writing-answer.ts values.ts sidebar-layout.ts sidebar.ts sidebar.css social.ts sync-contract.ts sync.ts tasks.ts team.css team.ts widgets.ts
""".split()
TEAM_TESTS = """
typst-worker.test.mjs
test_site_verification.py site_upgrade.py site_rollback_membership.py test_site_admin_ai.py test_site_scheduler.py test_site_accounts.py test_site_admin.py test_storage_quota.py teamspace-create.test.mjs site-accounts.test.mjs upload-cancel.test.mjs test_create_in_space.py sidebar-space-drop.test.mjs
test_asset_stream.py asset-http.test.mjs asset-worker.test.mjs asset-pump.test.mjs asset-session.test.mjs
headless.test.mjs live-pool.test.mjs search-positions.test.mjs logout.test.mjs workspace-cache.test.mjs social-data.test.mjs database-selection.test.mjs templates.test.mjs chat-behavior.test.ts form.test.mjs
test_skills.py test_skill_files.py skills.test.mjs database-summary.test.mjs test_proposal_contract.py test_agent_handoff.py test_restore_roundtrip.py restore.test.mjs
test_workspace_jobs.py test_workspace_usage.py test_workspace_lifecycle.py test_concurrent_order.py test_http_consistency.py tasks.test.mjs
test_schedule_contract.py chat.test.mjs ai-chart.test.mjs editor-actions.ts editor-fixture.ts widget-behavior.ts test_parity_harness.py cache.test.mjs interactions.test.mjs
client.test.ts client.test.mjs sync.test.ts sync.test.mjs y-document.test.mjs conftest.py rust_wire.py test_oauth.py test_remote_mcp.py test_mcp_writes.py test_page_layout.py test_gallery_covers.py test_mcp_history.py test_shared_agents.py test_tool_policy.py test_ai.py test_retrieval.py test_pdf_evidence.py test_agent_graph.py test_chat_trace.py test_ai_insert.py test_portraits.py test_maintenance.py test_live.py test_merge.py test_policies.py test_access_paths.py test_transport.py test_workspace.py test_workspaces.py
""".split()
PARITY = """
neon.mjs
ime-composition.mjs markdown-shortcuts.mjs block-attributes.mjs
calendar-range.mjs calendar-feed.mjs database-fixture.mjs database-edits.mjs picker-concurrency.mjs database-dates.mjs transfer-roundtrip.mjs collab-fixture.mjs changed-pages.mjs y-document.mjs page-fonts.mjs collab-editing.mjs collab-protected-conflict-and-offline-rebase.mjs collab-attachments.mjs collab-access.mjs chat-resume.mjs plan-review.mjs
teamspace-create.mjs unload-last-save.mjs teamspace-draft.mjs teamspace-queued.mjs teamspace-link.mjs teamspace-drag.mjs teamspace-settings.mjs site-accounts.mjs site-fixture.mjs site-lifecycle.mjs share-panel.mjs access-paths.mjs publish-preview.mjs guest-navigation.mjs share-invite.mjs share-invite-live.mjs
cache-settings.mjs asset-db.mjs media-cache.mjs media-network.mjs media-membership.mjs workspace-deletion.mjs media-playback.mjs asset-contract.mjs
__init__.py client.py run_parity.py stage1_core_auth_api.py stage2_realtime_share_mcp.py stage3_ai_service.py
page-appearance-and-history.mjs noop-history-and-peek-margins.mjs formatting-code-export-board.mjs slash-and-bulk-local-edits.mjs table-and-media-local-edits.mjs long-doc-local-edits.mjs block-workflows.mjs toggle-branches.mjs gesture-final.mjs page-layout.mjs page-outline.mjs collections.mjs import-resume.mjs pdf-evidence.mjs ocr-scan.jpg typst-preview.mjs staged-pages.mjs page-demand.mjs shared-index.mjs shared-live.mjs table-and-sidebar.mjs layouts-and-inbox.mjs workspace-social.mjs comment-spans.mjs
stage4_load_benchmark.py browser.mjs search-index.mjs search-persistence.mjs source-import.mjs shared-database.mjs workspace-features.mjs motion.mjs motion-fixture.mjs ai-chart.mjs app-lifecycle.mjs source-chooser.mjs backup-import.mjs sync-contract.mjs bench_frontend.mjs verify_cache_and_sidebar.mjs
""".split()
SOURCE.update('tests/parity/'+name for name in PARITY)
SOURCE.update('tests/typecheck/'+name for name in ('check.ts','client.ts','editor.ts'))
TEAM_LAB = """
fake_provider.py qa_team.py team_process.py team_load.py team_mcp.py paint.ts paint.js agent-bench/README.md agent-bench/benchmark.py
agent-bench/package-lock.json agent-bench/package.json agent-bench/requirements.in agent-bench/vercel.ts
""".split()
WEB_TS = """
markdown-inline.ts calendar-feed.ts calendar-import.ts calendar-projection.ts calendar-range.ts calendar-edit.ts month-view.ts timeline-row.ts font-picker.ts page-fonts.ts
media-preload.ts media-lifecycle.ts
database-rows.ts database-cells.ts database-table.ts editor-structure.ts local-edits.ts editor-commands.ts database-grid-ops.ts database-selection.ts database-types.ts
access.ts app.ts archive.ts backup.ts blocks.ts cells.ts import-plan.ts import-receipt.ts collection-schema.ts collection-rules.ts collections.ts code-block.ts column-drag.ts page-layout.ts page-outline.ts page-widgets.ts database.ts database-summary.ts diagram-renderer.ts db-formula.d.ts db-interact.d.ts db-query.d.ts db-virtual.d.ts editor.ts formula.ts history.ts icons.ts layouts.ts media.ts migration.ts model.ts motion.ts navigation.ts search-rank.ts panels.ts picker.ts properties.ts recents.ts rich.ts seed.ts simple.ts table-drag.ts state.ts storage.ts templates.ts transfer-checks.ts transfer.ts types.ts ui.ts uploads.ts view-filters.ts views.ts
skin.ts source-reader.ts source-import.ts
""".split()
RUST_CORE = """
Cargo.toml Cargo.lock
boundless-formula/Cargo.toml boundless-formula/examples/diff_eval.rs
boundless-formula/src/lib.rs boundless-formula/src/builtins.rs boundless-formula/src/bytecode.rs
boundless-formula/src/date.rs boundless-formula/src/eval.rs boundless-formula/src/graph.rs
boundless-formula/src/lexer.rs boundless-formula/src/parser.rs boundless-formula/src/value.rs
boundless-core/Cargo.toml boundless-core/tests/merge_regression.rs
boundless-core/src/lib.rs boundless-core/src/main.rs boundless-core/src/server.rs
boundless-core/src/store.rs boundless-core/src/access.rs
boundless-core/src/tools.rs boundless-core/src/ai_boundary.rs
boundless-team/Cargo.toml boundless-team/src/admin.rs
boundless-team/src/agent.rs boundless-team/src/agent_bridge.rs boundless-team/src/agent_guard.rs boundless-team/src/agent_history.rs boundless-team/src/agent_tests.rs boundless-team/src/auth.rs
boundless-team/src/column_guard_tests.rs boundless-team/src/common.rs boundless-team/src/dispatch.rs boundless-team/src/expired.html
boundless-team/src/files.rs boundless-team/src/files_tests.rs boundless-team/src/grants.rs boundless-team/src/http.rs
boundless-team/src/live.rs boundless-team/src/main.rs boundless-team/src/markdown.rs boundless-team/src/markdown_tests.rs
boundless-team/src/mcp.rs boundless-team/src/missing.html boundless-team/src/oauth.rs
boundless-team/src/overlay.rs boundless-team/src/page_search.rs boundless-team/src/preferences.rs boundless-team/src/projection.rs
boundless-team/src/reach.rs boundless-team/src/refs.rs boundless-team/src/review.rs
boundless-team/src/rich.rs boundless-team/src/y_document.rs boundless-team/src/schema.rs boundless-team/src/schema.sql boundless-team/src/general_access.sql
boundless-team/src/scope.rs boundless-team/src/sharing.rs boundless-team/src/site.rs
boundless-team/src/site_registry.sql boundless-team/src/site_identity.rs boundless-team/src/site_verification.rs
boundless-team/src/site_admin.rs boundless-team/src/site_accounts.rs boundless-team/src/storage_quota.rs boundless-team/src/storage_audit.rs
boundless-team/src/social.rs boundless-team/src/store.rs boundless-team/src/tool_api.rs
boundless-team/src/tool_db.rs boundless-team/src/tool_design.rs boundless-team/src/tool_scope.rs boundless-team/src/tool_write.rs
boundless-team/src/tools.json boundless-team/src/worker.rs boundless-team/src/worker_tests.rs boundless-team/src/workspaces.rs
""".split()
SOURCE.update({'ops/diagram/'+name for name in ('package.json','package-lock.json','tsconfig.json','worker.ts','build.mjs')})
SOURCE.update({'tsconfig.media.json','workers/asset-worker.ts'})
TYPST_VENDOR = '''
NOTICE.typst README.md compiler.mjs compiler.wasm.gz kai.cmap.gz kai.ttf.gz
LibertinusSerif-Regular.otf.gz LibertinusSerif-Bold.otf.gz LibertinusSerif-Italic.otf.gz NewCMMath-Regular.otf.gz
'''.split()
SOURCE.update('client/vendor/typst/'+filename for filename in TYPST_VENDOR)
PDF_VENDOR = '''
LICENSE.cmaps LICENSE.corejs LICENSE.pdfjs LICENSE.tessdata LICENSE.tesseract NOTICE.ocr NOTICE.pdf README.md
chi_sim.traineddata.gz cmaps.json.gz eng.traineddata.gz pdf.min.mjs pdf.worker.min.mjs
tesseract-core-lstm.cjs tesseract-core-lstm.wasm.gz
'''.split()
SOURCE.update('client/vendor/pdf/'+filename for filename in PDF_VENDOR)
SOURCE.update({'package-lock.json','ops/team-build.mjs','ops/team-build.ts','ops/engine-build.mjs','ops/engine-build.ts','ops/web-build.ts','tsconfig.json','tsconfig.engine.json','tsconfig.web.json','tsconfig.scripts.json','engine/formula-engine.ts','engine/query.ts','engine/table-interaction.ts','engine/virtual.ts','bench/dataset.ts','bench/team-interactions.mjs','bench/long-document.mjs','bench/long-document-structure.mjs','bench/priority-open.mjs','bench/semantic-retrieval.py','ops/zh-vectors.py','bench/run-bench.ts','bench/prototypes-compare.ts','pytest.ini','requirements-team.in',
               'requirements-team.txt','requirements-team-dev.txt','docs/team.md','docs/team-validation.md'})
for prefix,names in [('team/',TEAM),('client/',TEAM_UI),('web/',WEB_TS),('tests/team/',TEAM_TESTS),('lab/',TEAM_LAB),('rust/',RUST_CORE)]:
    SOURCE.update(prefix+name for name in names)


def _input(name):
    f=ROOT/name
    if f.is_symlink() or not f.is_file() or ROOT not in f.resolve().parents:
        raise RuntimeError('Refusing invalid release path: '+name)
    return f.read_bytes()


def manifest(runtime=False):
    files=set(RUNTIME)
    files.update('public/'+name for name in PUBLIC)
    if not runtime:
        files.update(SOURCE)
        files.update('docs/'+name for name in DOCS)
        files.update('tests/'+name for name in TESTS)
    for name in sorted(files):
        yield name,_input(name)


def bundle(runtime=False,as_zip=False):
    content=io.BytesIO()
    if as_zip:
        with zipfile.ZipFile(content,'w') as archive:
            for name,data in manifest(runtime):
                info=zipfile.ZipInfo('boundless-notes/'+name,(2026,1,1,0,0,0))
                info.external_attr=0o100644<<16
                archive.writestr(info,data,compress_type=zipfile.ZIP_DEFLATED)
    else:
        with gzip.GzipFile(fileobj=content,mode='wb',mtime=0) as stream, tarfile.open(mode='w',fileobj=stream,format=tarfile.USTAR_FORMAT) as arc:
            for name,data in manifest(runtime):
                info=tarfile.TarInfo(name if runtime else 'boundless-notes/'+name)
                info.size=len(data)
                info.mode=0o644
                arc.addfile(info,io.BytesIO(data))
    return content.getvalue()


def source_artifacts():
    # The single-user distribution and the Team HTTP API have separate versions.
    version=json.loads(_input('package.json')).get('version')
    if not isinstance(version,str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9a-zA-Z.-]+)?(?:\+[0-9a-zA-Z.-]+)?',version):
        raise ValueError('Invalid source release version')
    stem='boundless-notes-'+version
    return [stem+'.zip',stem+'.tar.gz','boundless.html']


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--runtime',action='store_true',help='Only build the remote runtime archive.')
    ap.add_argument('--out',type=Path,default=ROOT/'dist')
    args=ap.parse_args()
    args.out.mkdir(exist_ok=True,parents=True)
    names=['runtime.tar.gz'] if args.runtime else source_artifacts()
    lines=[]
    for name in names:
        data=generate().encode('utf-8') if name=='boundless.html' else bundle(args.runtime,name.endswith('zip'))
        (args.out/name).write_bytes(data)
        lines.append(hashlib.sha256(data).hexdigest()+'  '+name)
    (args.out/('runtime.sha256' if args.runtime else 'SHA256SUMS.txt')).write_text('\n'.join(lines)+'\n')
    print('\n'.join(lines))


if __name__=='__main__':
    main()
