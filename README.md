<p align="center">
  <strong><a href="https://notes.qijixing.fun/s/eyx_O2HKXfqOeLXh6r9eoksIoNEikffLxvuEyI3wB8U/">在线浏览笔记示例 ↗</a> · 无需登录</strong><br />
  在「槐花小馆」翻咖啡配方，在「橘子厨房」看一周菜单，还有植物图鉴、日程打卡和阅读追剧手帐。<br />
  打开长文《一条河的十六站》，用目录从第一站跳到最后一站。示例页顶部也有「提 Bug」入口。
</p>

<div align="center">
  <img src="public/boundless.svg" alt="星念笔记 · AstraNoema" width="76" height="76" />
  <h1>星念笔记 · AstraNoema</h1>
  <p><strong>会思考的工作空间。</strong></p>
  <p>开源、可私有部署的现代 Notion 替代品</p>
  <p>块编辑器 · 三栏排版与 KaTeX 公式 · 8 视图数据库与原生图表 · 多工作区实时协作 · 大文件断点续传 · 内置 AI 与远程 MCP</p>
  <p>
    <a href="#45-秒产品演示">▶ 45 秒新版演示</a> ·
    <a href="README.en.md">English</a> ·
    <a href="#复制给-ai一键部署到你的服务器">一键部署</a> ·
    <a href="docs/guide.md">使用指南</a> ·
    <a href="docs/team.md">协作与 AI</a> ·
    <a href="#rust-team">从源码运行</a> ·
    <a href="docs/remote-mcp.md">远程 MCP</a> ·
    <a href="docs/deploy.md">部署与备份</a> ·
    <a href="CHANGELOG.md">版本记录</a> ·
    <a href="LICENSE">MIT 许可证</a>
  </p>
</div>

---

**星念笔记（AstraNoema）** 把文档、多维表格和实时协作放在同一个自托管工作区里。笔记和附件由你保管。使用外部 AI 时，所选内容会发送给你配置的模型服务。

**一个工作区，从自己写到一起写。** 先创建自己的账号，随时邀请同事或朋友协作。内置 AI 可以按需开启。

[复制 AI 部署提示词](#复制给-ai一键部署到你的服务器) · [在本机运行](#rust-team) · [升级与回退](docs/deploy.md)

[长文目录与搜索](docs/reading-and-recovery.md) · [网页剪藏与书摘](docs/migrate.md#网页剪藏与读书摘录) · [只读日历](docs/migrate.md#只读日历同步) · [PDF 与扫描件](docs/reading-and-recovery.md#从回答核对-pdf-原文) · [Typst 预览](docs/reading-and-recovery.md#预览-typst-技术文档) · [附件占用](docs/reading-and-recovery.md#核对附件占用)

## 45 秒产品演示

> 点击下方动图可直接打开带配乐的完整版演示视频（[`docs/assets/boundless-demo.mp4`](docs/assets/boundless-demo.mp4)，1280×720 · 45 秒）。

[![星念笔记新版产品演示（点击观看完整有声视频）](docs/assets/demo-preview.gif)](docs/assets/boundless-demo.mp4)

| 时间段 | 演示内容 |
| --- | --- |
| `00:00 – 00:05` | 现代工作区总览：三栏 KPI 排版、KaTeX 数学公式、收藏/共享/私人侧边栏与内嵌数据库 |
| `00:05 – 00:14` | 输入 `/柱状图` 秒建图表：自动生成「分类」「数值」列与配套数据表，支持一键「填入示例数据」 |
| `00:14 – 00:23` | 原生 4 种图表（柱状图 / 条形图 / 折线图 / 环形图）顶部 1 键切换，同一份数据联动表格与看板 |
| `00:23 – 00:30` | 多工作区切换、对齐 Notion 的统一设置弹窗、模板中心与深浅双主题无缝切换 |
| `00:30 – 00:37` | 内置 AI 助手（页面/选区上下文、修改预览）、多模型配置与一键连接 Codex 远程 MCP |
| `00:37 – 00:45` | 自托管与开源项目介绍。当前架构见下方启动指南 |

---

## 核心特性实景展示

### 1. 现代块编辑器、三栏排版与 KaTeX 公式

每个页面由可自由拖放、嵌套与批量转换的内容块组成，支持两栏 / 三栏自由分栏、行内与块级 KaTeX 数学公式、标注框、折叠块、代码块、目录、网页书签、合并单元格简单表格，以及带侧边栏滚动位置保持的顺滑导航体验。

![星念笔记现代工作区：三栏指标卡片、KaTeX 数学公式与原生柱状图](docs/assets/shot-workspace.png)

### 2. 8 视图数据库与原生可视化图表（手动 & AI 均原生支持）

数据库中的每一条记录本身也是一篇完整页面。同一数据源支持 **表格、看板、列表、画廊、日历、时间线、图表、录入表单** 8 种视图无缝切换；图表视图原生提供 **柱状图、条形图、折线图、环形图** 4 种图形：

- **斜杠直建**：正文输入 `/柱状图`、`/条形图`、`/折线图`、`/环形图` 或 `/饼图`，自动创建带「分类」「数值」列及配套 **数据表** 标签的组件；空表时提供「切到数据表录入」「新建记录」「填入示例数据」一键引导。
- **顶部 1 键控制**：图表右上角直接内置 **图表类型 / 分组依据 / 统计值** 三个快捷下拉，支持一键「新建数值列」，无需翻找深层菜单。
- **高性能表格引擎**：TypeScript 虚拟滚动支撑 10 万级数据行，支持列冻结、跨格粘贴、批量编辑、三层嵌套筛选条件组、子项目树、人员列与公式/关联/汇总属性。

<table>
  <tr>
    <td><img src="docs/assets/shot-charts.png" alt="原生图表与顶部 1 键快捷控制栏" /></td>
    <td><img src="docs/assets/shot-slash-chart.png" alt="输入 /柱状图 秒建图表并一键填入示例数据" /></td>
  </tr>
  <tr>
    <td align="center"><sub>原生柱状图与顶部 1 键切换图型 / 分组 / 统计值</sub></td>
    <td align="center"><sub>输入 <code>/柱状图</code> 自动配齐数据表，一键填入示例数据即刻成图</sub></td>
  </tr>
</table>

### 3. 多工作区、统一设置中心与团队实时协作

- 在**设置**中搜索账号、成员、外观、通知、设备、侧边栏、导入导出、AI、MCP 和活动日志。各工作区独立管理成员与页面权限。
- 在**设置 → 偏好 → 外观**选择雾松、宣纸、晴海、星野、杏暮或石墨。六款皮肤均支持浅色、深色与跟随系统，保存在当前浏览器。每页的字体和封面仍可单独设置。
- 点侧栏**共享**旁的「＋」或「开始协作」，新建私人页面并打开共享面板。选择成员、群组和权限后确认邀请。工作区外的协作者可用一次性邀请链接加入。
- 在**设置 → 团队与群组**创建团队空间。点空间名旁的「＋」创建团队页面，或把自己拥有的顶层页面拖入可编辑的团队空间，核对权限变化后确认。
- 使用模板新建页面，通过历史版本和回收站恢复内容。实时协作支持光标、@ 提及、区块评论和增量同步。公开链接可设为查看、评论或编辑。

![统一设置弹窗：偏好、工作空间、成员、AI 与模型及 MCP 连接](docs/assets/shot-settings.png)

### 4. 内置 AI 助手与远程 MCP

- **内置 AI 助手**：支持按账号独立配置 OpenAI 兼容供应商（自动适配 `/responses` 与 `/chat/completions`，新建或留空 Base URL 默认支持 [api.qijixing.fun](https://api.qijixing.fun)）。支持选区改写、整页按需阅读、`@` 引用页面、**直接创建原生图表数据库组件**、流式草稿预览与一键撤销。
- **共享自定义代理与自动化**：可为团队成员创建限定资料范围的专属代理，支持定时与事件驱动后台任务。
- **[连接 AI 客户端](docs/remote-mcp.md)**。把同一份配置提示词发给正在使用的 AI。在浏览器确认可用页面、数据库和操作权限，按连接管理审批与撤销。

<table>
  <tr>
    <td><img src="docs/assets/shot-ai.png" alt="内置 AI 助手侧边栏与按需阅读预览" /></td>
    <td><img src="docs/assets/shot-mcp.png" alt="MCP 与连接：一键复制 Codex 配置提示词与权限审计" /></td>
  </tr>
  <tr>
    <td align="center"><sub>内置 AI 助手：页面上下文、步骤追踪与修改前预览</sub></td>
    <td align="center"><sub>远程 MCP：一键复制 Codex 配置提示词与细粒度操作审计</sub></td>
  </tr>
</table>

---

## 开始使用

先创建自己的账号，写下第一篇笔记。要一起编辑时，在「分享」里邀请成员，选择页面和权限。新增成员后仍在原工作区继续写，已有笔记、附件和历史都留在原处。

### Docker

在仓库根目录运行。首次安装使用空卷，按终端提示设置所有者。已有工作区请跳过第二行。

```sh
docker compose build team
docker compose run --rm --no-deps team init
docker compose up -d --no-build --wait team
```

打开 [本机工作区](http://127.0.0.1:29664/)。默认只运行 Rust。需要内置 AI 时，先执行 `export BOUNDLESS_TEAM_TARGET=team-ai`，再执行第一和第三行。两种启动方式共用一个卷。升级时保持原来的 Compose 项目名和端口。[容器操作指南](docs/team-container.md)

<a id="rust-team"></a>

### 从源码启动

在 Linux 或 macOS 上准备 Node.js 24、npm 和稳定版 Rust。

```sh
npm ci
npm run build
npm start -- --data "$PWD/.local/team-workspace"
```

首次启动后在本机创建账号。启用 AI 前停止上面的进程，在原目录启动。可选进程使用 Python 3.12。

```sh
python3.12 -m venv .local/ai
.local/ai/bin/python -m pip install -r requirements-team.txt
npm run start:ai -- --data "$PWD/.local/team-workspace"
```

Rust 处理笔记和数据库读写、附件、权限、分享、实时协作和远程 MCP。Python 通过私有套接字接收 AI 请求，生成的改动由 Rust 复核并提交。关闭 AI 后仍可编辑、分享和邀请成员。[运行与存储](docs/rust-team.md) · [模型与代理](docs/team.md)

## 复制给 AI，一键部署到你的服务器

```text
请部署星念笔记 AstraNoema，源码为 https://github.com/somethingforheheda/AstraNoema 。
先只读检查已有进程、版本、数据目录、卷名、密钥保管方式、域名和备份。
已有站点先核验可恢复的完整备份，保留原数据路径、账号、附件和各子工作区。
使用仓库默认 Dockerfile 和 compose.yaml。Rust 是唯一主服务，按我的需要启用 Python AI。
仅对全新空卷执行 init，由我在交互终端创建所有者，不要在聊天或日志里记录密码。
升级只替换程序，沿用项目名、卷和原有站点地址，禁止清库或同时启动两个主服务。
对外提供服务时用 HTTPS 反代 Web 端口并转发 WebSocket，不公开 CLI 端口或 AI 套接字。
按 docs/deploy.md 验证健康状态、登录、附件和协作。失败时恢复上个可用程序并报告结果。
```

## 离线使用

执行 `python3 ops/standalone.py` 生成 `dist/boundless.html`，在浏览器打开即可。离线文件使用本地 IndexedDB，不连接笔记站点。更换设备或清理浏览器数据前请导出 `.ink` 备份。

## 更多资料

[使用指南](docs/guide.md) · [导入与导出](docs/migrate.md) · [数据库](docs/database-v3.md) · [远程 MCP](docs/remote-mcp.md) · [本地 CLI](docs/agents.md) · [部署、备份与恢复](docs/deploy.md) · [开发与验证](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [MIT 许可证](LICENSE)
