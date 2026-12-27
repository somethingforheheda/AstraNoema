# Rust 团队版

`rust/boundless-team` 提供独立的团队版 HTTP 服务。编辑器和团队数据格式保持不变。可以在 Linux 或 macOS 构建，使用同一代 Python 团队版创建的工作区，也可以在本机空目录初始化账号。

| 功能 | 运行位置 |
| --- | --- |
| 静态资源、会话、邀请、访问权限、公开分享、工作区 | Rust 和 SQLite |
| 笔记、数据库、历史、评论、通知、头像、断点续传和下载 | Rust 和 SQLite |
| 在线状态、光标、区块冲突、增量同步 | Rust WebSocket |
| 远程 MCP、OAuth、命令行、工具预览、确认与撤销 | Rust |
| 模型配置、流式回答、代理、文档提取、语音转写、计划任务 | 可选的本机 Python 进程 |
| 渲染、用户交互、浏览器公式与表格视图 | TypeScript |

使用 Docker 时请从[团队版容器指南](team-container.md)开始。下文介绍从源码构建的方式。

## 本机启动

准备稳定版 Rust 和 Cargo、C 编译器、Node.js 24 与 npm。在源码根目录构建网页和服务。

```sh
npm ci
npm run build:engine
npm run build:team
cargo build --locked --release --manifest-path rust/Cargo.toml -p boundless-team
rust/target/release/boundless-team --root "$PWD" --data "$PWD/.local/team-workspace" --port 29664
```

在本机浏览器打开 [无界笔记](http://127.0.0.1:29664/)。只允许在本机进行首次设置。未启用 AI 时，笔记、协作和 MCP 可以独立使用。AI 请求会返回服务不可用。

### 启用 AI

先按[团队版部署说明](team.md)建立 Python 3.12 虚拟环境并安装项目依赖。停止上一个进程后运行以下命令。

```sh
rust/target/release/boundless-team --root "$PWD" --data "$PWD/.local/team-workspace" \
  --port 29664 --ai-python "$PWD/.local/venv/bin/python"
```

Rust 启动并监管 Python 子进程，通过私有 Unix 套接字转发已认证的模型、文档提取和语音请求。Worker 读取当前账号的模型配置，运行 LangGraph 和 Deep Agents。它保留对配置、会话和任务数据的必要访问。两者在同一台机器上，使用同一个团队数据目录。Worker 退出后 Rust 会重新启动它。已经中断的生成需要手动重试。

### 一次修改怎样保存

| 来源 | 从哪里取得权限 | 保存与恢复 |
| --- | --- | --- |
| 网页编辑 | 登录会话或公开链接、当前页及记录角色 | Rust 校验版本和可编辑范围，提交后通知协作者。编辑器负责本地撤销。 |
| 内置 AI | 原请求的会话、工作区、来源、整页或选区、审批方式 | Rust 为本轮生成分配一次性请求标识。Worker 只提交候选改动。Rust 生成预览、复核权限并保存笔记及回执，按原操作撤销。 |
| 外部 MCP | OAuth 或个人令牌的用户、授权范围、操作权限和页面策略 | Rust 用同一套笔记提交与冲突检查处理工具调用，按连接权限和操作风险决定是否需要审批。审批与撤销限定在原通道。 |
| 定时和事件任务 | 创建者的当前账号、指定来源与额度 | Worker 只读来源，将结果写入创建者的个人会话。任务不会自动改动页面。 |

预览与确认之间发生变化时，服务端再次检查账号、共享范围、锁和目标内容。不同区块的独立修改可以合并。同一目标冲突或权限收紧时，重新打开页面核对后再提交。重复确认会复用原回执。撤销追加时保留其他区块后续保存的内容。

每次调用模型处理笔记前，Worker 通过私有套接字向 Rust 核对来源。交互请求沿用当前登录会话，任务请求根据运行中的任务记录查找所属账号。失去授权、任务被暂停或无法核对时，服务会停止这次调用。Worker 在登记额度时还会复核账号、权限版本、代理及模型配置。笔记正文的按需读取、选区裁剪和历史上下文整理仍由 Python 执行。

保存回复前，服务会再次核对原会话、工作空间、来源和对话请求。生成过程中删除对话、撤销会话或收回来源权限，迟到的回复不会重新创建对话。已发出的模型请求仍计入调用量。定时任务在登记调用额度时校验该次任务是否仍在运行。升级重启时先完成中断恢复，再接收新的生成请求。

AI 生成过程不经过外部 MCP。独立运行 Python 团队服务时仍由 Python 处理写入。切换主服务前，应先用隔离副本验证登录、待确认提案、已保存的修改及撤销。

## 替换现有团队服务

1. 使用[团队版备份和恢复流程](team.md)在隔离路径演练恢复，妥善保管原工作区的密钥。仅使用团队版目录，保留数据库、WAL、附件和子工作区。在升级前确认已有所有者且没有待认领数据。
2. 在同一个域名和相同数据目录上，先停旧进程，再启动新版本。保持原有密钥来源和运行身份。每个工作区仅运行一个主进程，避免重复调度和在线状态分裂。
3. 在现有 HTTPS 反向代理后添加启动参数 `--origin https://notes.example.org --web-port 29664 --cli-port 29663`。两个端口均只监听本机回环。只代理 Web 端口，保留原 Host、Origin、WebSocket 升级和 AI 流式响应。由反向代理覆盖客户端地址头。CLI 端口保持本机私有。
4. 检查 `/mode.json`、登录、静态资源、WebSocket 和 OAuth。Web 响应包含 `X-Boundless-Engine: rust`，`Server-Timing` 记录应用处理到响应头就绪的时间，排除网络和流式正文传输。
5. 若需回退，停掉 Rust 和其 Worker，使用同一份当前数据与相同密钥启动匹配的 Python 团队版。不要用旧备份覆盖切换后的新增内容。

工作区之间只按服务端生成的相同账号 ID 关联。分别在两个工作区注册的同名账号各自登录。MCP 仍受账号权限、授权范围及页面 AI 策略限制。区块冲突、共享页面确认和撤销均在服务端检查。

## 大工作区的刷新和切页

登录后，浏览器会在 IndexedDB 缓存服务器已确认的页面和数据库，按账号和工作区分开存放。再次打开时先向服务器核对身份、权限和版本，再合并增量。数据不完整或本机存储不可用时会从服务器重新加载。退出账号时清理所有工作区的副本。公开链接下的访客不使用这份缓存。共用设备上请在用完后退出账号。

服务器验证访问权限后，可以先显示当前页的标题和一小段纯文字，等待同步完成后再开放编辑。侧栏较长时分批加载，达到 480 个可见条目后只渲染视口附近的行。较大的工作区会在后台建立本次会话的正文搜索和反向链接索引。搜索、数据库、对话和设置按需加载。手动打包时请保留同一次构建生成的 `team/static/chunks.json` 和清单内的所有脚本。

登录用户的未同步编辑会在此设备上单独暂存，最长保留 7 天。在同一浏览器内重新打开工作区后，系统会检查账号、工作区、权限和记录版本，再提示是否恢复。冲突内容可以下载核对。退出账号会清理本机副本。浏览器禁用存储、附件仍在上传或关闭发生在写入完成前时，最新输入可能没有保存。请等到显示已保存再关闭页面。

## 附件加载和设备存储

在团队版打开一个页面，从「设置 → 存储与缓存」查看图片、音频、视频和其他文件的本机占用。开启「附件缓存」后可选自动、仅 Wi-Fi 或按需预加载。网络类型未知时，「仅 Wi-Fi」按需加载。点击播放或主动点击「预缓存此页」仍会传输数据。外部播放器由相应网站提供，不进入本机附件库。

- 每个账号的工作区单独管理容量。默认上限为 2 GiB，按浏览器可用空间向下调整，不预占空间。无法估算可用容量时最多使用 256 MiB。浏览器仍可回收本机存储。
- 「预缓存此页」只固定本页直接引用的站内附件。不会递归下载子页、关联数据库或第三方媒体。自动清理优先移除近期没有访问且未固定的内容。取消固定后，文件可以继续留在普通缓存，直到空间不足、来源消失或用户清理。
- 使用「清理本机缓存」会移除当前工作区的附件缓存和固定记录。服务器上的原件、编辑器未同步草稿和其他工作区保留。账号退出时清理该设备上各工作区的附件副本。
- 打开附件需要联网核对当前登录、访问范围和文件版本。网络断开后，已缓冲的音视频可能继续播放一段时间。关掉标签后没有离线重开功能。公开链接和访客不持久化附件。

### 部署检查

附件加速需要同源 HTTPS 或本机回环、Service Worker 与 IndexedDB。缺少支持时回到常规联网加载。浏览器应能从站点根路径取得当前构建的 Worker 脚本，反向代理应保留 Range、If-Range、ETag 以及核验所需的响应头。仅对同源、符合条件的成员请求启用私有协商缓存。代理不得把受保护的附件存成可共享的公共文件。

登录用户的缓存按账号、工作区、授权代次和资源版本隔离。每次读取先经服务端确认，再从本机取已覆盖区间，按需补齐缺失范围。单个缓存片段最多 512 KiB。下载原件、外链嵌入和公开页面沿用各自的访问规则。

## 可复跑的验收

使用 Python 开发环境和已构建的网页。以下命令在回环地址上使用一次性示例目录。模型测试使用本地模拟响应。

```sh
export BOUNDLESS_TEAM_BIN="$PWD/rust/target/release/boundless-team"
cargo test --locked --manifest-path rust/Cargo.toml -p boundless-team
node --expose-gc bench/team-interactions.mjs --check
python tests/rust_team_compat.py
python tests/rust_team_compat.py --ai
node --test tests/parity/sync-contract.mjs
env -u BOUNDLESS_TEAM_BIN node --test tests/parity/sync-contract.mjs
python tests/rust_team_check.py
python -m tests.parity.run_parity --spawn-both --scale-pages 5000 --clients 4 --rounds 10
node tests/parity/verify_cache_and_sidebar.mjs
node tests/parity/backup-import.mjs
env -u BOUNDLESS_TEAM_BIN node tests/parity/backup-import.mjs
node tests/parity/bench_frontend.mjs --pages 5000 --roots 800
node tests/browser-team-v3.ts
python lab/team_load.py --clients 6 --pages 10000 --rounds 30
env -u BOUNDLESS_TEAM_BIN python lab/team_load.py --clients 6 --pages 10000 --rounds 30
```

- 交互基准在一万行、二十列的模拟工作区中测量单页输入、撤销、重做、新建页面与搜索的逻辑耗时。它排除了界面绘制和网络传输。
- 双后端对照会创建临时工作区，核对必测用例、响应字段、并发写入结果及重启后的内容。浏览器基准会核对 12 次切页的目标标题，并统计解码后的同步接口响应体字节数。切页耗时从点击算到渲染目标后的下一帧。
- 请将 `CHROME_PATH` 指向独立的 `chrome-headless-shell`。浏览器用例只允许访问示例站点。Linux 的进程恢复检查需要 `pgrep`。
- 安装过 Codex CLI 时可单独用 `BOUNDLESS_TEST_CODEX=1 python -m pytest tests/team/test_oauth.py::test_codex_mcp_login` 检查两种授权存储方式。测试使用临时 HOME 与 CODEX_HOME。
- `tests/rust_team_compat.py` 复用 HTTP 和 WebSocket 用例。直接替换 Python 时钟、模型或内部对象的测试继续由原 Python 测试套件覆盖。独立进程补测见 `tests/team/rust_wire.py` 和 `tests/rust_team_check.py`。
- 压测时间包括回环 HTTP、服务器处理和驱动端等待。首次同步从发起同步请求到读取全部响应字节。协作延迟从同一轮并发写入开始，到某客户端收到最后一笔变动并同步完成。Linux 的峰值 RSS 只统计被测服务进程，基础压测关闭 Rust 的 AI 子进程。这些指标不能代替公网浏览器的交互测量。
