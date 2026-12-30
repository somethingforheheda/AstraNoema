# 星念笔记验证清单

## 当前协作规则

从 [2026 年 12 月 24 日的版本](../CHANGELOG.md)起，同页成员可以在不同区块上并行工作。内置 AI 和外部 MCP 写入时会检查目标区块或记录。协作者正在编辑目标时暂停写入。预览后其他段落的独立改动可以保留，目标变化或结构冲突时需要重新预览。详见[团队版说明](team.md)。

[Rust 主服务](rust-team.md)在 2026 年 12 月 26 日加入。按[开发指南](../CONTRIBUTING.md)准备依赖、构建网页并设置 `BOUNDLESS_TEAM_BIN` 后，可以单独复核这两条路径。

```sh
python tests/rust_team_compat.py tests/team/rust_wire.py::test_real_websocket_blocks_only_conflicting_changes
BOUNDLESS_TEST_AI=1 python tests/rust_team_compat.py tests/team/rust_wire.py::test_worker_sees_live_edits_and_notifies_on_commit
```

第一条检查 MCP 和编辑提交在同一区块被占用时返回冲突，换到不同区块后可以提交。第二条检查 AI 改标题时的协作冲突、重试和同步通知。


## 回归测试

按[开发指南](../CONTRIBUTING.md)安装依赖，生成前端资源和 Rust 程序。以下命令只使用独立的临时工作区和模拟模型。

```sh
export BOUNDLESS_TEAM_BIN="$PWD/rust/target/release/boundless-team"
export PYTHON="$PWD/.local/ci/bin/python"
cargo test --workspace --locked --manifest-path rust/Cargo.toml
npm test
node --test tests/parity/sync-contract.mjs tests/parity/asset-contract.mjs
python tests/rust_team_compat.py
python tests/rust_team_compat.py --ai
python tests/rust_team_check.py
python -m tests.parity.run_parity --spawn --scale-pages 5000 --clients 4 --rounds 10
python lab/team_mcp.py
```

第一组 HTTP 契约验证不启动 Python AI。第二组由 Rust 拉起真实 Worker，模型调用使用本地模拟数据。需要注入分步模型回复或精确控制执行顺序时，使用 `python -m pytest` 运行相应测试。公开 HTTP 和 WebSocket 始终由 Rust 监听。

`tests/rust_team_check.py` 验证账号和会话、审批、分片上传、工作区调度、授权和进程恢复。设置 `BOUNDLESS_PRIOR_BIN` 为已构建的前一版本 Rust 可执行文件，可以在同一个合成工作区上验证升级与代码回退。

使用隔离的 Chromium Headless Shell 运行浏览器测试。将 `CHROME_PATH` 指向它的绝对路径后执行 `npm run test:browser`。不加载个人浏览器配置和真实工作区。完整检查还包含源代码归档重建、公式差分和两个 Docker 构建目标，见[工作流](../.github/workflows/ci.yml)。
