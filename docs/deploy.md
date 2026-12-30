# 部署、升级和恢复

[首页](../README.md) · [Docker](team-container.md) · [源码启动](rust-team.md) · [协作与 AI](team.md) · [远程 MCP](remote-mcp.md)

AstraNoema 的 Web、WebSocket、远程 MCP 和笔记读写都由 `boundless-team` 处理。首次使用时创建一个所有者账号，后续在「分享」或「设置 → 成员」里邀请其他人。启用 AI 不需要复制工作区。

## 安装

推荐使用默认的 `compose.yaml`。在装有 Docker Compose v2 的主机上，从仓库根目录运行下列命令。Python 脚本只是 Compose 命令的便捷入口，也可以按[容器指南](team-container.md)直接运行 Docker。

```sh
# 仅首次安装，在全新的空卷里交互创建所有者
python3 ops/deploy.py --init
# 已有工作区，开启 AI
python3 ops/deploy.py --ai
# 确认主服务已就绪
python3 ops/verify.py http://127.0.0.1:29664
```

`--no-ai` 关闭 AI。`--no-build` 使用已准备的匹配镜像。指定自定义端口、项目名或 AI 目标时，请把这些设置保存在部署环境中，后续维护沿用相同配置。脚本不会读取或重置密码。账号初始化只在交互终端里完成。

## 升级前核对

1. 记录上一个可用程序或镜像、站点源地址、实际挂载、运行身份和 AI 配置。默认 Compose 项目名是 `boundless-team`，卷名是 `boundless-team_team-data`。部署时指定过项目名的，继续使用原名。
2. 等待编辑保存和 AI 任务结束，停止唯一主服务。确认数据库、附件和子工作区都在原路径。为整个卷或数据目录建立可恢复的离线副本。保留文件权限、SQLite 的 WAL、独立密钥和原有应用版本，密钥另存于受控位置。
3. 在隔离路径恢复副本，核对主工作区和各个子工作区的完整性、账号、历史、附件和登录。禁止让演练副本连接真实的 AI 提供商、发送任务或对外提供服务。副本验证通过后再切换程序。
4. 对已有目录正常启动即可执行数据库升级。避免重复执行 `init`，不要删除数据卷。运行 `docker compose ps` 和 `docker compose exec -T team team-container health`，检查登录、读写、邀请、页面授权、附件下载及实时同步。启用 HTTPS 时用实际站点源地址运行 `ops/verify.py`。

## 备份内容

以下路径相对于数据目录。容器内的数据目录为 `/var/lib/boundless-team/workspace`。

| 路径 | 内容 |
| --- | --- |
| `team.sqlite3` 及其 WAL | 工作区、账号、页面、历史、权限、会话、AI 配置和任务 |
| `files/notebook.sqlite3` 及其 WAL | 附件索引 |
| `files/` | 图片、视频、其他文件与未完成的上传 |
| `vault.key` | 按需生成的本地加密密钥。使用外部密钥的站点还要保管原密钥来源 |
| `workspaces/<id>/` | 每个子工作区的数据库、附件和密钥 |

**原样恢复或发布回退需要完整的离线副本。** 只复制主数据库会遗漏子工作区、媒体文件和密钥。保存副本时检查备份目录位于数据目录和代码仓库之外。

## 在还原副本上预演

使用目标版本的 Rust 程序运行下列命令。它会在指定副本上应用正常的数据库升级，依次打开主工作区及登记的子工作区，检查密钥可用性和两套 SQLite 文件的完整性及外键。它不监听网络端口，也不启动 AI。检查只在已隔离的还原副本上执行。还应单独核对附件文件的大小和摘要。

```sh
rust/target/release/boundless-team --verify-copy /srv/restore/notes
```

## 制作可移交的副本

在安装了 Python 3.12 和项目依赖的维护环境中，以下工具可在停服后制作一份移除会话、邀请、访问令牌和公开链接的副本。工具会暂停自动任务，清理待确认提案和撤销回执，不包括未完成的上传。源目录保持原样。

```sh
python -m team.maintenance backup /srv/notes/workspace /srv/backups/notes-copy
python -m team.maintenance restore /srv/backups/notes-copy /srv/restore/notes --vault /srv/secure/notes-keys
```

目标必须是尚不存在的路径，父目录必须已存在。密钥目录按原相对路径保存 `vault.key` 及 `workspaces/<id>/vault.key`。使用同一个外部密钥时可传对应密钥文件。没有加密内容、也从未生成密钥时可省略 `--vault`。工具会检查登记的所有工作区、SQLite 完整性、附件大小和摘要。任何一个子工作区出错，整个目标都不会发布。恢复后需要重新登录并按需重新授权。

## HTTPS 和回退

公开站点使用独立 HTTPS 源地址，配置 `BOUNDLESS_TEAM_ORIGIN=https://notes.example.org`，参见 [Nginx 示例](../ops/boundless-nginx.conf.example)。只转发 Web 端口，保留 Host 与 WebSocket 升级头，关闭流式响应缓冲。不要暴露 CLI 端口、工作区目录、密钥或 AI 套接字。

如果发布检查失败，停止新进程，先核对数据库兼容性。兼容时恢复上一份程序及其依赖，沿用原数据。数据库已发生不兼容变更时，保留当前数据并在单独路径验证备份，确认如何处理升级后的新写入，再决定切换。禁止用旧副本直接覆盖有新写入的数据。
