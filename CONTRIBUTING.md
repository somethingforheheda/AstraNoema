# 参与 AstraNoema 开发

[项目首页](README.md) · [主服务](docs/rust-team.md) · [协作与 AI](docs/team.md) · [性能测试](docs/benchmarks.md) · [安全报告](SECURITY.md)

Rust 主服务提供 HTTP、WebSocket 和 MCP。AI 进程负责模型接入、资料检索和提案生成。提交、撤销、版本检查和笔记权限由 Rust 执行。纯前端离线 HTML 使用浏览器存储，可以单独生成。

## 本机开发

准备 Node.js 24、稳定版 Rust 和 Python 3.12。在独立测试目录运行，避免加载自己的账号、笔记或模型密钥。

```sh
npm ci
python3.12 -m venv .local/ci
. .local/ci/bin/activate
python -m pip install -r requirements-team-dev.txt
npm run build
export BOUNDLESS_TEAM_BIN="$PWD/rust/target/release/boundless-team"
python lab/qa_team.py --guided
```

示例使用临时目录和模拟模型。结束后可以运行[回归测试](docs/team-validation.md)。不要把演示账号用于正式站点。

## 改动位置

| 目录 | 维护内容 |
| --- | --- |
| `rust/boundless-team/src` | 站点、权限、存储、附件、协作、MCP 与 AI 写入审批 |
| `rust/boundless-formula` | 公式引擎与差分测试 |
| `team` | AI 进程、来源权限复核、代理、检索、计划任务与离线维护工具 |
| `web`、`engine` | 共享编辑器、视图、公式、数据导入导出和本地存储 |
| `client`、`workers` | 登录、增量同步、协作界面和浏览器 Worker |
| `ops` | 构建、源码清单、离线单文件打包与部署 |

编辑 TypeScript 后执行 `npm run build:engine`，将更新的受版本控制文件一起提交。`npm run build:team` 在 `team/static` 生成客户端资源，发布时必须使用同一次构建的清单和全部分块。修改依赖时同步锁文件。增删文件后检查 `ops/package.py` 的发布白名单以及 `.dockerignore`。

新增功能请补对应测试，注明实际验证的环境和未覆盖的场景。示例一律使用合成数据。不得提交真实工作区、日志、令牌、密钥、上传内容或本地配置。
