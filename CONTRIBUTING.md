# 参与开发

[项目首页](README.md) · [Rust 团队版](docs/rust-team.md) · [团队功能](docs/team.md) · [性能测试](docs/benchmarks.md) · [安全报告](SECURITY.md)

## 从干净源码启动团队版

在 Linux 或 macOS 上准备 Node.js 24、npm、稳定版 Rust、Cargo 和 C 编译器。在源码根目录运行以下命令。首次构建需要下载依赖。

```sh
npm ci
npm run build:engine
npm run build:team
cargo build --locked --manifest-path rust/Cargo.toml -p boundless-team

mkdir -p .local
demo="$(mktemp -d "$PWD/.local/team-dev.XXXXXXXX")"
rust/target/debug/boundless-team --root "$PWD" --data "$demo" --port 29664
```

打开 [本机团队版](http://127.0.0.1:29664/)，创建测试账号，写一页笔记。按 Ctrl+C 停止服务，再用相同的 `$demo` 路径启动，检查笔记是否保留。每次执行 `mktemp` 都会新建一个目录。同一目录同时只运行一个主服务。上面的命令使用 Cargo 默认输出路径，设置过 `CARGO_TARGET_DIR` 时请相应调整二进制路径。

普通编辑、权限、协作和 MCP 可由 Rust 独立提供。运行测试、启用可选 AI Worker 或对照 Python 团队版时，再安装 Python 3.12 的开发依赖。后面的命令都在激活的虚拟环境中运行。

```sh
python3.12 -m venv .local/venv
. .local/venv/bin/activate
python -m pip install -r requirements-team-dev.txt
python -m pip check
```

停止原进程后，在相同启动命令末尾加上 `--ai-python "$PWD/.local/venv/bin/python"` 即可启用 Worker。需要试用模拟模型时，在独立的临时工作区运行 `BOUNDLESS_TEAM_BIN="$PWD/rust/target/debug/boundless-team" python lab/qa_team.py --guided`，按[本地演示步骤](docs/team.md)操作。`python -m team` 启动独立的 Python 团队服务。

## 修改哪份源码

| 手写源码 | 负责的功能 | 生成物或验证入口 |
| --- | --- | --- |
| `rust/boundless-team/src/` | 账号、工作区、权限、笔记、历史、附件、WebSocket、OAuth 与 MCP | `cargo test --locked --manifest-path rust/Cargo.toml -p boundless-team` |
| `rust/boundless-core/`、`rust/boundless-formula/` | 个人版实验服务、共享逻辑与公式计算 | Rust 工作区测试、[公式差分](tests/formula_parity_check.mjs) |
| `team/worker.py`、`team/agents.py`、`team/automation.py` 和 `team/` 其他模块 | 可选 AI 进程、模型、代理、任务、独立 Python 团队服务和迁移工具 | `python -m pytest -q tests/team` |
| `web/*.ts` | 通用编辑器、富文本、视图、存储、导入与导出 | `npm run build:engine` 生成 `public/*.js` 和根目录的 `access.js` |
| `engine/*.ts` | 公式、查询、虚拟滚动和表格交互 | 同一命令生成 `public/db-*.js` |
| `lab/paint.ts`、`tests/browser-{motion,storage,uploads}.ts` | 输入计时与浏览器手工检查 | 同一命令生成各自目录中的同名 JS |
| `client/*.ts`、`client/*.css` | 团队入口、同步、草稿、搜索、成员与 AI 界面 | `npm run build:team` 生成 `team/static/` |
| `public/` 下的 HTML、CSS 和图标 | 浏览器版与单人版的页面和样式 | [单文件打包器](ops/standalone.py) |
| `server.py`、`notebook_api.py`、`boundless.py` | Python 单人版、工具定义、命令行和标准输入输出 MCP | `python -B -m unittest discover -s tests` |

修改带有 `Auto-generated` 文件头的 JS 时，按文件头找到对应的 TypeScript。提交源码和重新生成的 JS。团队版会读取这些 JS，所以两处都改动时先构建引擎，再构建团队版。`team/static/` 由本地生成，不提交。部署时保留同一次构建的 `chunks.json`、脚本与样式。

`build:engine` 已检查 `tsconfig.engine.json`、`tsconfig.web.json` 和 `tsconfig.scripts.json`，`build:team` 分别用 `tsconfig.json` 和 `tsconfig.media.json` 检查团队客户端与附件 Worker。通用网页、团队客户端、附件 Worker 和引擎都开启了严格类型检查。`tsconfig.engine.json` 同时严格检查 `web/types.ts`、`web/archive.ts` 与 `web/backup.ts`。开发脚本使用独立配置。调整登录与同步响应时请同步核对 `client/sync-contract.ts` 和 `tests/parity/sync-contract.mjs`。

## 开发约定

- 供单文件打包器使用的通用模块采用同目录单行具名导入，例如 `import {a,b} from './example.js'`。避免循环依赖、默认导出、导入别名和动态模块。
- 页面、属性、记录、块和视图使用稳定 ID。修改数据格式时兼容旧工作区，用隔离副本验证迁移、备份和恢复。
- 可撤销操作通过 `change` 提交，连续输入使用 `typing`。富文本进入 DOM 前用 `cleanHTML` 处理。公式交给受限表达式解释器计算。
- 新工具在 `notebook_api.SPEC` 中定义。读操作同步加入 `READS`，修改已有内容的工具加入 `GUARDED`。对照 Rust 工具定义与实现，覆盖预演、预览后撤权、版本过期、锁定、重复请求和失败后的数据状态。
- 同步中英文文案、用户手册和行为测试。检查可访问名称、键盘、窄屏和深浅色。接口定义变化后更新 OpenAPI。

```sh
python -B -c 'import json, notebook_api; print(json.dumps(notebook_api.openapi(), ensure_ascii=False, indent=2))' > docs/openapi.json
```

## 日常验证

小改动先跑相关文件或用例。下面的命令共用前面构建的网页与调试版服务。示例覆盖同步、授权收窄、断线重试、协作冲突和模拟模型确认。

```sh
node --test tests/team/sync.test.mjs
python -m pytest -q tests/team/test_tool_policy.py::test_revocation_narrowing_and_batch_escape
export BOUNDLESS_TEAM_BIN="$PWD/rust/target/debug/boundless-team"
python tests/rust_team_compat.py \
  tests/team/test_live.py::test_reconnect_lost_ack_and_revoke_while_editing \
  tests/team/rust_wire.py::test_real_websocket_blocks_only_conflicting_changes
BOUNDLESS_TEST_AI=1 python tests/rust_team_compat.py \
  tests/team/rust_wire.py::test_worker_sees_live_edits_and_notifies_on_commit
```

[公开工作流](.github/workflows/ci.yml)在拉取请求和推送到 `main` 时执行常规检查。它在干净环境安装依赖，用前面的命令检查类型、编译并构建团队服务。重新生成后，`public/`、`access.js`、`lab/paint.js` 和 `tests/browser-*.js` 如果有未提交的改动或新增文件，检查会失败。Git 工作树可用以下命令检查待提交文件。

```sh
git status --porcelain=v1 --untracked-files=all -- public access.js lab/paint.js 'tests/browser-*.js'
```

常规检查还运行以下测试和工作流列出的 Rust HTTP、WebSocket 用例。源码包解压重建单独安排在发布前。已有同一份构建时直接运行测试，`npm run test:team` 会额外重建团队网页。

```sh
export TZ=Asia/Shanghai
node --test tests/*.test.js tests/team/*.test.mjs
python -m pytest -q tests/test_*.py \
  --deselect=tests/test_release.py::TestRelease::test_team_build_from_source_archive
cargo test --locked --manifest-path rust/Cargo.toml --workspace
```

## 发布前验证

在 Actions 中为已通过常规检查的同一提交手动运行 **AstraNoema checks**。手动任务补跑下列发行版检查，不执行部署。工作流只读仓库，缓存依赖下载，使用临时账号、合成页面和本地模拟模型。真实 Codex CLI 登录测试需单独选择。测试不需要模型密钥或远程工作区。

在本机复跑时，沿用相同的网页构建、Python 环境和时区。进程恢复用例需要 `pgrep`，Linux 上由 `procps` 提供。保持 Python 断言开启。

```sh
cargo build --locked --release --manifest-path rust/Cargo.toml -p boundless-core -p boundless-team
cargo build --locked --release --manifest-path rust/Cargo.toml -p boundless-formula --example diff_eval
node tests/formula_parity_check.mjs
python tests/rust_core_check.py
python -m pytest -q tests/team \
  tests/test_release.py::TestRelease::test_team_build_from_source_archive

export BOUNDLESS_TEAM_BIN="$PWD/rust/target/release/boundless-team"
python tests/rust_team_compat.py
python tests/rust_team_compat.py --ai
python tests/rust_team_check.py
node --test tests/parity/sync-contract.mjs
env -u BOUNDLESS_TEAM_BIN node --test tests/parity/sync-contract.mjs
python -m tests.parity.run_parity --spawn-both --scale-pages 5000 --clients 4 --rounds 10
python lab/team_load.py --clients 6 --pages 10000 --rounds 30
```

显式设置 `CHROME_PATH` 指向专用的 `chrome-headless-shell` 或 `headless_shell` 可执行文件（启动器使用临时目录，缺少路径时停止），再从仓库根目录运行以下检查。两次都使用一次性账号和临时目录，会在浏览器导出备份，验证预览取消时没有上传，确认后刷新页面并重新下载附件。

```sh
node tests/parity/backup-import.mjs
env -u BOUNDLESS_TEAM_BIN node tests/parity/backup-import.mjs
```

[恢复用例](tests/team/test_maintenance.py)检查损坏附件中止、密钥缺失、恢复后旧会话与授权失效。[切换用例](tests/rust_team_check.py)验证 Python → Rust → Python 间的会话、重试回执、附件续传和 Worker 重启。双后端对照还会重启服务并回读并发写入的内容。浏览器交互和性能测量另见[性能测试](docs/benchmarks.md)。

## 单人版与打包

Python 单人版只依赖标准库和 SQLite。运行 `python3 -B server.py private --port 19644 --data .local/dev`，打开[模块入口](http://127.0.0.1:19644/index.html)。变更 TypeScript 后重新生成 JS 再刷新。首页 `/` 在服务启动时合并模块，改动后重启服务并核对打包首页。

- `python3 -B tests/large_upload.py` 生成 257 MiB 样本，检查上传、摘要、回读和尾部分段。预留约 1 GiB 临时空间。
- `python3 -B tests/browser_check.py` 启动[私有存储检查](http://127.0.0.1:19744/check.html)与[本地存储检查](http://127.0.0.1:19743/check.html)。在独立测试浏览器配置中分别点击 `Run checks`，确认出现 `All storage checks passed`。示例数据会保留在测试来源，按 Ctrl+C 结束服务。

```sh
python3 -B ops/package.py
python3 -B ops/package.py --runtime
```

第一条生成 `dist/` 中的源码 ZIP、tar.gz、单文件浏览器版和 `SHA256SUMS.txt`。第二条生成单人版运行包和 `runtime.sha256`。新增文件时同步检查 [打包清单](ops/package.py)。发布前核对版本号、摘要及归档内容，排除笔记、数据库、备份、日志、个人启动器、密钥和私有地址。

反馈问题时附上最小复现步骤、实际与预期结果、浏览器和系统版本、保存模式。涉及个人资料或安全问题时按[安全说明](SECURITY.md)报告。
