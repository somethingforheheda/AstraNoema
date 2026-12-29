# 如何复测性能

先选要回答的问题。行数描述表格大小，页数描述工作区大小，并发数由实际同时发请求的客户端决定。下表列出复跑配置。

| 问题 | 合成数据 | 客户端与环境 | 观察结果 |
| --- | --- | --- | --- |
| 十万行表格能否定位末行 | 主表 100,000 行 × 100 列 | 单个 Chromium 页面，本机静态服务 | 最后一行是否挂载、DOM 数量、滚动及单格编辑耗时 |
| 万页工作区能否同时保存不同区块 | 共 10,000 页，其中 1 页供协作 | 同机 6 个独立会话，每个会话使用 HTTP 和 WebSocket，连续 30 轮 | 180 次提交的确认时间、整轮同步时间、最终内容 |
| 打开团队页和切页要多久 | 新增 5,000 个页面，其中 800 个根页面 | 本机 1 个浏览器会话，1440 × 900 | 冷启动、缓存刷新、12 次切页和响应体大小 |
| 公网用户何时能开始编辑 | 独立测试站，记录实有的合成页面及附件规模 | 1 个远程浏览器会话，记录设备、网络和缓存状态 | 导航至目标页可编辑的时间，首次输入的响应另记 |

[早期并发记录](team-validation.md)保留了 Python 服务的历史读数。原记录没有注明 CPU、内存、磁盘、浏览器版本和源码提交。公开材料中也没有同条件的公网首屏样本。下列命令定义新一轮的测法，历史耗时不能用作当前 Rust 服务的容量或延迟承诺。

## 本机实测记录

2026 年 12 月 27 日，Apple M5（10 个逻辑核心，24 GiB 内存），macOS 27.0.1 arm64，Rust 1.95.0 release、Python 3.12.13、Node 25.8.1、无头 Chrome for Testing 149.0.7827.55。下文脚本在一台开发机上使用独立临时目录和回环网络运行。除注明轮数的对照测试外，每组执行一轮，数据均为现场生成。计时会受本机负载影响。

| 万页工作区，6 个会话各写 30 次 | 首次同步（单次） | 写入确认 P50 / P95 | 整轮修改可见 P50 / P95 |
| --- | ---: | ---: | ---: |
| Rust | 46.31 ms | 2.3 / 4.0 ms | 8.0 / 9.1 ms |
| Python | 106.28 ms | 42.1 / 101.5 ms | 93.2 / 154.0 ms |

两个后端各完成 180 次写入，首次同步正文均为 8,629,261 字节，最大增量均为 1,896 字节。独立的双后端一致性套件各通过 20 项，重启回读一致。

- **有缓存时的页面加载**　Rust 团队服务下，新增 5,000 页、800 个根页面。首次导航至标题可见为 217.5 ms，缓存刷新为 74.4 ms，各测一次。对应的团队 API 解码响应体合计为 2,248,335 和 1,067 字节。12 次切页 P50 为 29.9 ms，P95 为 32.1 ms。这些数据不含公网往返和首次登录。
- **十万行表格**　优化前的 `77505ff` 在 100 列、定位到末行时有 1,444 个 DOM 元素。从替换文档到两帧回调为 217.9 ms。30 次单格编辑同步调用 P95 为 0.7 ms，等到下一帧的 P95 为 17.0 ms。

在同一台机器上，将新版基准脚本分别用于 `77505ff` 和改为直接取消行动画的版本。两版各测 3 轮，轮换先后次序串行执行，每轮纵横各跳滚 30 次。下表记录三轮中位数。两版各轮都实际渲染到第 100,000 行和第 100 列。

| 100,000 行 × 100 列 | 纵向换算帧率 | 纵向超过 20 ms 的比例 | 纵向阶段长任务数 | 横向换算帧率 |
| --- | ---: | ---: | ---: | ---: |
| 逐行查询动画后回收 | 25.4 | 93.3% | 13 | 60 |
| 回收时取消已登记的动画 | 60 | 0% | 0 | 60 |

新版本三轮纵向慢帧占比分别为 3.3%、0%、0%。帧率以浏览器回调间隔换算，显示上限为 60。

## 准备与记录

按照[开发指南](../CONTRIBUTING.md)安装依赖并构建网页。后端测量使用发行版二进制和已激活的 Python 3.12 环境。已有同一份发行版时复用它。

```sh
cargo build --locked --release --manifest-path rust/Cargo.toml -p boundless-team
export BOUNDLESS_TEAM_BIN="$PWD/rust/target/release/boundless-team"
node -p 'JSON.stringify({os:process.platform,arch:process.arch,node:process.version,cpu:require("node:os").cpus()[0].model,logical:require("node:os").cpus().length,ramGiB:Math.round(require("node:os").totalmem()/2**30)})'
rustc -V
python -V
```

浏览器测试使用 `playwright-core`。请显式指定独立安装的 `chrome-headless-shell`。启动器使用一次性配置，拒绝个人浏览器和无效路径。

```sh
export CHROME_PATH="/path/to/chrome-headless-shell"
"$CHROME_PATH" --version
```

对比两版时固定数据规模、机器、并行任务、工具链、时区和浏览器版本。记录源码提交、构建配置、操作系统、磁盘类型、容器 CPU 与内存限制。客户端与服务器分开时分别记录两端的规格、网络往返时间和代理。每份报告带上实际命令、样本量、失败次数和原始输出。公开前去掉地址、账号、会话和页面内容。

以下本机用例只用合成数据。保持 Python 断言开启，若脚本失败，先检查数据一致性。P50 和 P95 取样本按耗时升序排列后第 ⌈0.50 × n⌉ 和第 ⌈0.95 × n⌉ 项。每组只有一次的读数按单次值报告。

## 长文的列表、分栏与末段

在临时团队服务测量每个按键到下一帧及第二帧回调的时间。默认生成 7 页，每页 2,048 块，分别覆盖普通段落、密集标题、两种嵌套编号、上文有分栏、上文有数据库和栏内编辑。页面首开耗时和保存耗时与按键计时分开。每轮还会核对未编辑的段落是否保留、Yjs 增量保存、撤销重做后的显示与最终读回。

```sh
export BOUNDLESS_TEAM_BIN="$PWD/rust/target/release/boundless-team"
node bench/long-document-structure.mjs
BOUNDLESS_BENCH_WIDTH=390 BOUNDLESS_BENCH_ROUNDS=2 node bench/long-document-structure.mjs
```

一次只运行一组测试。要与此前整页重绘的版本对照，可在旧版的独立副本使用同一脚本并加 `--legacy`，仅放宽对旧版保留节点和增量协议的要求。用 `BOUNDLESS_BENCH_PAGES=deep,database,lane` 可只测其中三种页面。

### 长文最后一段输入

在同一浏览器版本、窗口和机器负载下分别运行以下命令。每页前 2,048 块相同，最后一段的长度由 UTF-8 字节数指定。每轮依次输入英文、退格、用浏览器组合事件确认中文、再退格。计时分别到第一帧和第二帧回调，另行核对光标位于末尾、组词时未提前保存、请求使用增量、无关节点仍在、服务器读回和刷新后正文一致。

```sh
BOUNDLESS_BENCH_TAIL_BYTES=4096 node bench/long-document.mjs --tail-typing
BOUNDLESS_BENCH_TAIL_BYTES=16384 node bench/long-document.mjs --tail-typing
BOUNDLESS_BENCH_TAIL_BYTES=65536 node bench/long-document.mjs --tail-typing
```

默认末段为 64 KiB，允许 3 到 262,144 字节。使用项目专用测试浏览器及独立服务，模拟的是网页收到的输入事件。实际系统候选窗口不在计时范围。普通段落的回车、合并和整块删除另用 `--tail` 测试。

用 `BOUNDLESS_BENCH_TAIL_MARKS` 设置末段行内元素总数。默认 0，依次交替加粗和高亮，两端及标注之间留有普通文字。至少需要 2 × 标注数 + 1 个字符。`tailBytes` 只计可见文字，`htmlBytes` 包含标签。例如 64 KiB 同一段文字加 1,800 处标注后，HTML 为 83,536 字节。设定正数标注数后加上 `--tail-colors`，可用工具栏的红色文字和黄色背景交替标注，检查带颜色段落的中文组合输入、选区、粘贴、撤销及保存后重载。

```sh
for marks in 0 200 600 1800; do
  BOUNDLESS_BENCH_TAIL_MARKS=$marks BOUNDLESS_BENCH_TAIL_BYTES=65536 BOUNDLESS_BENCH_ROUNDS=3 \
    node bench/long-document.mjs --tail-typing --tail-burst > "tail-$marks.jsonl"
done
```

`--tail-burst` 在原有四次按键后加入两组连续输入，逐轮交换先后次序。每组按六个双字词执行 18 次拼音更新和 6 次确认。`settled` 每词等待保存回执，`rapid` 仅等待帧回调，允许保存请求合并。两组都核对 Yjs、服务器 HTML、光标与原节点，反选并删除追加的文字。计时之外还验证选区组词替换、撤销重做、模拟 HTML 粘贴、回车与退格、组词期间远端锁页和重载。粘贴使用临时事件，不读取系统剪贴板。

`tail-burst` 中 `pre` 与 `confirmed` 分别记录每次拼音更新和确认。时间单位为毫秒。`first` 和 `second` 从浏览器捕获事件到相应帧回调，拼音更新只等首帧。`wall` 从发出指令到收到首帧结果，包含协议往返和浏览器调度。`sync` 是事件捕获至冒泡的耗时，事件未冒泡时为空，按键的默认编辑行为可能发生在其后。`delta` 记录整组主线程、脚本、布局及样式耗时和布局次数，`tasks` 列出此间启动的长任务时长，`bytes` 列出实际保存请求的字节数。对比版本时用相同脚本、浏览器和服务，交替切换版本顺序，分开统计两种输入节奏。

## 十万行虚拟表格

```sh
node tests/browser-e2e-v3.ts
node bench/run-bench.ts --scenarios extreme --out bench/results/table.json
```

[数据生成器](../bench/dataset.ts)默认使用固定种子 `20261223`。主表包含中文、日期、空值、公式、关联和稀疏字段，另有 24 条关联记录。先用 `--scenarios medium` 可测 10,000 行 × 30 列。

- [末行检查](../tests/browser-e2e-v3.ts)滚到底部后等待三个动画帧，核对第 100,000 行 `r_99999` 已挂载且页面 DOM 元素少于 3,000 个。通过该断言说明末行可以定位。
- [渲染基准](../bench/run-bench.ts)在 1440 × 900 的无头浏览器里将已解析的文档放入内存。`ttiMs` 从替换文档前算到两个动画帧回调之后。数据生成、JSON 读取、登录、IndexedDB 写入及网络保存均在这个计时区间之外。
- 横向和纵向都操作当前表格的 `.db-vscroll`。每次移动后等待滚动事件及渲染回调，最后核对实际滚动位置与挂载的行或列索引。横向没有溢出时该方向的读数为 `null`。每个阶段结束后单独等待长任务观察器上报，阶段计数含该时段并发执行的汇总等工作。
- 30 次单格编辑轮流修改前 10 条记录。脚本给临时会话显式授予测试记录的编辑权，逐一检查最终值、同步基线、30 条撤销记录和 10 个修改目标，防止把被拒绝的空操作计入成绩。`editSyncP95Ms` 截止同步调用返回，`editP95Ms` 截止下一次动画帧回调。网络提交计时器已取消。其他字段见[数据库引擎验收](database-v3.md)。

`node --expose-gc bench/team-interactions.mjs --check` 单独检查 Node 里的编辑与搜索逻辑。该脚本使用 10,000 行 × 20 列，预热 1 轮后取 7 轮的中位数。20 ms 预算仅适用于脚本指定的输入、撤销、重做、新建和查询操作，不含 DOM、存储和网络。

## 同页并发与重启回读

```sh
python lab/team_load.py --clients 6 --pages 10000 --rounds 30
env -u BOUNDLESS_TEAM_BIN python lab/team_load.py --clients 6 --pages 10000 --rounds 30
```

第一条使用前面指定的 Rust 服务，第二条启动 Python 服务。核对输出中的 `backend`。每次由[压测脚本](../lab/team_load.py)创建临时工作区和随机回环端口。每轮从同一版本并发修改同页的不同区块。脚本检查提交编号互异，逐个会话拉取增量并核对每个区块的本轮标记。Rust 测量关闭 AI Worker。

| 字段 | 计时或统计范围 |
| --- | --- |
| `initial_sync_ms`、`initial_bytes` | 第一个会话首次全量同步的单次耗时与响应体字节数。计时到 HTTP 正文读完，解析 JSON 另计 |
| `ack_ms` | 从整轮并发开始到每个写入请求返回并解析确认结果 |
| `all_writes_visible_ms` | 从同一起点到每个会话收到同步信号、拉取增量并取得本轮最后一次修订 |
| `maximum_delta_bytes` | 任意一次增量拉取的最大响应体字节数 |
| `server_peak_rss_kib` | Linux 从被测服务进程读取的峰值常驻内存。无法读取时为 `null` |

两种延迟都包含回环传输和驱动程序的调度等待，均不含浏览器防抖、布局和绘制。每轮等待所有会话完成后才开始下一轮，不能从写入总数推算持续吞吐量。

### 历史对照

早期 Python 团队服务的同机记录采用 **10 个会话**。使用以下参数可以复建相同规模。原记录中 1,000 页共 300 次写入，确认 P95 为 55.2 ms，整轮可见 P95 为 77.5 ms。10,000 页共 160 次写入，分别为 169.0 ms 和 190.8 ms。两组都未经过公网。

```sh
env -u BOUNDLESS_TEAM_BIN python lab/team_load.py --clients 10 --pages 1000 --rounds 30
env -u BOUNDLESS_TEAM_BIN python lab/team_load.py --clients 10 --pages 10000 --rounds 16
```

### 双后端一致性

```sh
python -m tests.parity.run_parity --spawn-both --scale-pages 5000 --clients 4 --rounds 10 --out bench/results/parity.json
```

[双后端测试](../tests/parity/run_parity.py)为两个服务分别创建独立目录，先检查授权、协作、MCP 和 AI 隔离。[并发阶段](../tests/parity/stage4_load_benchmark.py)另建 5,000 个子页，4 个客户端连续写 10 轮，每轮核对全部区块。重启后再次检查子页数和末轮内容。这里的并发耗时从各自调用提交接口开始，整轮回读在计时范围之外。验收时核对两个后端的 `restart` 均为 `PASS`，且 `parity_diffs` 为空。

## 本机浏览器首屏、切页和键入

```sh
node tests/parity/bench_frontend.mjs --pages 5000 --roots 800 --out bench/results/frontend.json
node tests/parity/verify_cache_and_sidebar.mjs
node tests/browser-team-v3.ts
```

[首屏脚本](../tests/parity/bench_frontend.mjs)提前创建测试账号和页面。冷启动从首次导航算起，缓存刷新从重新加载算起，两者都等到启动遮罩隐藏且目标文档标题非空。每次只测一个样本。脚本核对热加载确实发出了增量同步。`api_team_bytes` 只累计观测窗口中 `/api/team` 解码后的响应体，不含静态文件和 HTTP 头。

切页从点击侧栏开始，核对目标标题并再等一个动画帧。每组 12 次，按本脚本的取法 P95 等于该组最大值。第二条命令另用合成工作区验证缓存隔离和侧栏，第三条用两个账号验证编辑、冲突和持久化。

历史记录中还有一组 1,000 页工作区、前台连续输入 108 个字符的测量，P50 约 10.1 ms，P95 约 19.1 ms。使用下列命令打开 [Python 演示站](http://127.0.0.1:29668/)，登录示例账号，在数据库页的可编辑正文里连续输入，记录右下角计数和分位数，刷新核对内容。

```sh
env -u BOUNDLESS_TEAM_BIN python lab/qa_team.py --guided --measure --port 29668
```

[输入计时器](../lab/paint.ts)从前台真实 `beforeinput` 事件算到下一帧回调后的首次定时器执行。它只保留最近 400 次观测，输入法可能让字符数与事件数不同。屏幕物理显示延迟和服务端确认另测。

## 公网首屏交互

仅在有授权的独立 HTTPS 测试站操作。使用一个测试账号和有编辑权的普通合成页，固定页面规模、浏览器窗口与网络条件。不要将会批量写入的本机对照脚本指向已有工作区。

1. 在独立浏览器配置中登录。用开发者工具的 Performance 面板录制重新加载，保留截图。分别记录首次显示目标标题、标题获得编辑能力和首次键入后文字出现的时间。标题预览可能早于编辑器就绪。
2. 冷测使用新测试配置，单列登录时间。热测在相同账号、页面和缓存条件下刷新。分别记录每次观测、错误和样本数。只在合成页测试输入。
3. 需要拆分网络耗时时，可把下方示例域名替换为测试站域名。命令只取未登录的首页，不发送登录凭据。三个值分别是从请求开始到收到首字节、读完正文的秒数和下载字节数。

```sh
curl --fail --silent --show-error --output /dev/null \
  --write-out 'ttfb_s=%{time_starttransfer} total_s=%{time_total} bytes=%{size_download}\n' \
  https://notes.example.org/
```

浏览器交互时间按录制结果报告。首页 HTTP 耗时、响应头中的 `Server-Timing` 和回环基准各有独立的计时范围。
