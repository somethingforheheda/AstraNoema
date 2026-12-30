<p align="center">
  <strong><a href="https://notes.qijixing.fun/s/eyx_O2HKXfqOeLXh6r9eoksIoNEikffLxvuEyI3wB8U/">Browse the sample notebook (Chinese) ↗</a> · No sign-in required</strong><br />
  Explore five templates for coffee recipes, weekly meals, garden plants, daily routines, and tracking books and shows.<br />
  Use the outline to jump from the first stop to the last in a river journal. The top of the sample page links to the bug tracker.
</p>

<div align="center">
  <img src="public/boundless.svg" alt="AstraNoema" width="76" height="76" />
  <h1>AstraNoema · 星念笔记</h1>
  <p><strong>A workspace that thinks.</strong></p>
  <p>An open-source, self-hosted modern Notion alternative</p>
  <p>Block Editor · 3-Column &amp; KaTeX Equations · 8-View Databases &amp; Native Charts · Multi-Workspace Real-Time Collaboration · Resumable Large Uploads · Built-in AI &amp; Remote MCP</p>
  <p>
    <a href="#45-second-product-demo">▶ 45-Second Demo</a> ·
    <a href="README.md">简体中文</a> ·
    <a href="#deploy-to-your-server-with-an-ai-agent">Deploy with AI</a> ·
    <a href="docs/guide.md">Guide (ZH)</a> ·
    <a href="docs/team.md">Team &amp; AI (ZH)</a> ·
    <a href="#rust-team">Run from source</a> ·
    <a href="docs/remote-mcp.md">Remote MCP (ZH)</a> ·
    <a href="docs/deploy.md">Deployment</a> ·
    <a href="CHANGELOG.md">Changelog</a> ·
    <a href="LICENSE">MIT License</a>
  </p>
</div>

---

**AstraNoema** brings documents, databases, and live collaboration into one self-hosted workspace. You control the storage for your notes and attachments. When you use an external AI provider, AstraNoema sends the selected content to that provider.

**Start with one account.** Invite collaborators when you are ready. Everyone works in the same workspace, with built-in AI available on demand.

[Copy an AI deployment prompt](#deploy-to-your-server-with-an-ai-agent) · [Run locally](#rust-team) · [Upgrade and roll back](docs/deploy.md)

Guides in Chinese · [Page outline and search](docs/reading-and-recovery.md) · [Web clips and highlights](docs/migrate.md#网页剪藏与读书摘录) · [Read-only calendars](docs/migrate.md#只读日历同步) · [PDF and OCR](docs/reading-and-recovery.md#从回答核对-pdf-原文) · [Typst preview](docs/reading-and-recovery.md#预览-typst-技术文档) · [Storage details](docs/reading-and-recovery.md#核对附件占用)

## 45-Second Product Demo

> Click the animated preview below to open the full 45-second HD video with audio ([`docs/assets/boundless-demo.mp4`](docs/assets/boundless-demo.mp4), 1280×720).

[![AstraNoema Product Demo — Click to watch full video with audio](docs/assets/demo-preview.gif)](docs/assets/boundless-demo.mp4)

| Chapter | What’s Shown |
| --- | --- |
| `00:00 – 00:05` | Modern workspace overview: 3-column KPI cards, KaTeX math equations, Favorites/Shared/Private sidebar & inline databases |
| `00:05 – 00:14` | Instant `/column` (`/柱状图`) slash creation: auto-wires Category & Value columns + paired Table view + 1-click sample seeding |
| `00:14 – 00:23` | 4 native chart types (Vertical Bar, Horizontal Bar, Line, Donut) with 1-click header controls + Table & Kanban Board views |
| `00:23 – 00:30` | Multi-workspace switcher, unified Notion-style Settings modal, Template Gallery & live Dark/Light theme wipe |
| `00:30 – 00:37` | Built-in AI assistant (scoped page/selection context & diff previews), multi-provider model config & 1-click Codex Remote MCP |
| `00:37 – 00:45` | Self-hosting and open source. See the setup guide below for the current architecture. |

---

## Visual Feature Tour

### 1. Block Editor, Multi-Column Layouts & KaTeX Equations

Every page is built from draggable, nestable blocks supporting 2- and 3-column layouts, inline and display KaTeX math formulas, callouts, toggles, syntax blocks, table of contents, web bookmarks, merged-cell simple tables, multi-block turn-into/move actions, and scroll-preserving sidebar navigation.

![AstraNoema modern workspace with 3-column cards, KaTeX equation, and native column chart](docs/assets/shot-workspace.png)

### 2. 8-View Databases & Native Interactive Charts (Manual + AI)

Every database record is a full page. Share one data source seamlessly across **Table, Board, List, Gallery, Calendar, Timeline, Chart, and Form** views. Chart views natively render **Vertical Bar (`column`), Horizontal Bar (`bar`), Line (`line`), and Donut (`donut`)** visualizations:

- **Instant slash creation**: Type `/column`, `/bar`, `/line`, `/donut`, or `/pie` (or Chinese equivalents) to create a chart database pre-equipped with Category & Value properties and a paired **Table** tab — plus empty-state buttons to jump straight to the table or seed starter rows.
- **1-click inline controls**: Switch chart type, grouping property, or numeric measure directly from the chart header (including 1-click **New number property** creation).
- **High-performance v3 engine**: TypeScript virtual scrolling handles 100k-row tables smoothly with frozen columns, multi-cell paste, bulk editing, 3-level filter groups, sub-items, Person properties, formulas, relations, and rollups.

<table>
  <tr>
    <td><img src="docs/assets/shot-charts.png" alt="Native chart with 1-click inline quick controls" /></td>
    <td><img src="docs/assets/shot-slash-chart.png" alt="Slash chart creation and 1-click sample data seeding" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Native column chart with 1-click inline type, group &amp; measure controls</sub></td>
    <td align="center"><sub>Slash chart creation with auto-paired Table view &amp; 1-click sample data</sub></td>
  </tr>
</table>

### 3. Multi-Workspace, Unified Settings & Real-Time Collaboration

- Search **Settings** for accounts, members, appearance, devices, notifications, the sidebar, import and export, AI, MCP and activity logs. Each workspace has its own membership and page permissions.
- In **Settings → Preferences → Appearance**, choose Pine, Rice paper, Ocean, Starlight, Apricot or Graphite. Each skin supports light, dark and system modes. Your browser remembers the choice across workspaces. Fonts and covers still belong to individual pages.
- Click **+** beside **Shared** or choose **Start collaborating** to create a private page and open **Share**. Select people or groups, review access and confirm. For someone outside the workspace, use **Invite by link** and send the single-use link privately.
- In **Settings → Teamspaces & groups**, create a teamspace. Use **+** beside its name to add a page, or drag a top-level page you own into a teamspace you can edit. Review access changes before confirming.
- Start from a template and recover pages from history or Trash. Collaborate with live cursors, @mentions, block comments and incremental sync. Public links can allow viewing, commenting or editing.

![Unified Notion-style Settings modal](docs/assets/shot-settings.png)

### 4. Built-in AI Assistant & Remote MCP

- **Built-in AI**: Configure per-account OpenAI-compatible endpoints (automatic `/responses` and `/chat/completions` fallback; defaults to [api.qijixing.fun](https://api.qijixing.fun) when left blank). Supports selection rewrites, on-demand page/database reading, `@` page references, **native page chart creation**, streaming edit previews, and one-click undo.
- **Shared Custom Agents & Automations**: Define reusable agents scoped to specific pages/databases with per-member read or propose-edit permissions, plus scheduled and event-driven background tasks.
- **[Remote MCP](docs/remote-mcp.md)** uses one setup prompt across compatible clients. Use browser OAuth to choose pages, databases and operations for each connection.

<table>
  <tr>
    <td><img src="docs/assets/shot-ai.png" alt="Built-in AI assistant dock with scoped reading and previews" /></td>
    <td><img src="docs/assets/shot-mcp.png" alt="Remote MCP settings with 1-click Codex setup prompt" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Built-in AI assistant with step tracing &amp; diff previews before apply</sub></td>
    <td align="center"><sub>Remote MCP with 1-click Codex Desktop/CLI setup &amp; operation audit</sub></td>
  </tr>
</table>

---

## Get started

Create your account and start writing. When you want to collaborate, use **Share** to invite someone and choose their access. Your notes, history and attachments stay in the same workspace.

### Run with Docker

Run these commands at the repository root. The second command sets up the owner interactively and runs **only on a new, empty volume**.

```sh
docker compose build team
docker compose run --rm --no-deps team init
docker compose up -d --no-build --wait team
```

Open [your workspace](http://127.0.0.1:29664/). The default container runs Rust alone. For built-in AI, set `export BOUNDLESS_TEAM_TARGET=team-ai` and repeat the first and third commands. Keep the same Compose project, volume and port across updates. [Container guide](docs/team-container.md)

<a id="rust-team"></a>

### Run from source

On Linux or macOS, install Node.js 24, npm and stable Rust.

```sh
npm ci
npm run build
npm start -- --data "$PWD/.local/team-workspace"
```

Create the first account on loopback. To enable AI, stop the process and start it again against the same directory with Python 3.12.

```sh
python3.12 -m venv .local/ai
.local/ai/bin/python -m pip install -r requirements-team.txt
npm run start:ai -- --data "$PWD/.local/team-workspace"
```

Rust handles documents, databases, attachments, access control, sharing, real-time collaboration and remote MCP. The optional Python worker receives AI requests over a private Unix socket. Rust reviews and commits proposed changes. Editing, sharing and invitations also work with AI disabled.

## Deploy to Your Server with an AI Agent

```text
Deploy AstraNoema from https://github.com/somethingforheheda/AstraNoema .
Inspect the existing deployment, version, data path, volumes, key storage, domain and backups first.
Before upgrading, verify a full restorable backup of every workspace, including accounts, files and keys.
Use Dockerfile and compose.yaml. Run the Rust service and enable the optional Python AI worker only if requested.
Use init only for an empty volume. Let me set the owner password interactively. Keep secrets out of logs and chat.
Preserve the project name, data path, volume and origin. Never reinitialize a database or run two servers on one volume.
For public access, proxy the web listener over HTTPS with WebSocket support. Keep the CLI and AI sockets private.
Follow docs/deploy.md to verify readiness, login, files and collaboration. Restore the previous application if checks fail.
```

## Work offline

Run `python3 ops/standalone.py` and open `dist/boundless.html`. The file stores your work in the browser's IndexedDB. Export an `.ink` backup before switching devices or clearing site data.

## Further reading

[User guide](docs/guide.md) · [Import and export](docs/migrate.md) · [Remote MCP](docs/remote-mcp.md) · [Local CLI](docs/agents.md) · [Deployment and backups](docs/deploy.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
