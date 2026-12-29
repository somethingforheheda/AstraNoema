# 用 Docker 运行 Rust 团队版

适用于 Linux Docker Engine 和 Docker Desktop 的 Linux 容器。请启用 BuildKit 和 Docker Compose v2，在源码根目录执行命令。宿主机只需安装 Docker。

| 构建目标 | 主服务 | AI 与文档提取 |
| --- | --- | --- |
| `team`（默认） | Rust | 关闭，镜像不含 Python |
| `team-ai` | Rust | 内置 Python 3.12 Worker，通过容器内的 Unix 套接字连接 |

两个目标使用同一个 Compose 服务和团队卷。原来的 `Dockerfile`、`compose.yaml` 和 `notebook` 卷继续用于单人版和浏览器版。

## 首次启动

以下命令创建一个新的团队工作区。要启用 AI，先在同一个终端执行 `export BOUNDLESS_TEAM_TARGET=team-ai`。默认端口被占用时，可先执行 `export BOUNDLESS_TEAM_PORT=30664`。

```sh
docker compose -f compose.team.yaml build team
docker compose -f compose.team.yaml run --rm --no-deps team init
docker compose -f compose.team.yaml up -d --no-build --wait team
```

执行 `init` 时，依次输入账号、显示名称、密码和确认密码，每项按回车。输入均不回显。账号以字母或数字开头，长度为 2 到 48 个字符。显示名称不超过 36 个字符，不含 `@`。密码至少 12 个字符。

`init` 只接受空卷，临时服务仅监听容器内回环地址。创建并验证所有者后才把工作区移入正式目录。普通启动要求已有可登录的所有者且没有待认领账号。已有团队数据请跳过初始化，按[团队版切换步骤](rust-team.md#替换现有团队服务)先演练恢复。

在本机打开 [星念笔记](http://127.0.0.1:29664/) 并登录。自定义端口时请同步修改网址。首次启用默认仅邀请。主工作区所有者可在「设置 → 站点管理」调整[注册方式和配额](team.md#注册与配额)。启用 AI 后，每位用户在「设置 → AI 与模型」配置自己的服务商和 API Key。

## 自检

```sh
docker compose -f compose.team.yaml ps
docker compose -f compose.team.yaml exec -T team team-container health
curl -fsSi "http://127.0.0.1:${BOUNDLESS_TEAM_PORT:-29664}/mode.json"
```

健康检查成功时退出码为 0。响应头应包含 `X-Boundless-Engine: rust`，响应正文中的 `team` 和 `ready` 均为 `true`，`claim` 为 `false`。AI 镜像还检查 Worker 的私有套接字。检查不会调用外部模型。

若启动失败，先执行 `docker compose -f compose.team.yaml logs --tail=50 team`，核对卷、端口和运行权限。切换了终端时，请重新设置相同的目标和端口。

## 切换 AI 和升级

下例启用 AI。关闭时将 `team-ai` 改为 `team`。升级时保持当前目标。先备份，再构建，最后替换同一个服务。已有卷只需启动，无需再次执行 `init`。

```sh
export BOUNDLESS_TEAM_TARGET=team-ai
docker compose -f compose.team.yaml build team
docker compose -f compose.team.yaml up -d --no-build --wait team
docker compose -f compose.team.yaml exec -T team team-container health
```

默认项目名为 `boundless-team`，数据卷为 `boundless-team_team-data`。使用 `-p` 时，所有命令都要使用相同的项目名。卷挂载在 `/var/lib/boundless-team`，其中 `workspace/` 包含团队数据库、附件、子工作区和按需生成的 `vault.key`。运行身份为 `65532:65532`。同一个卷只运行一个主服务。

停止服务可执行 `docker compose -f compose.team.yaml stop team`。离线备份请在停止后保存完整卷，包括 WAL 文件和密钥。回退前先停止当前服务，使用兼容的原版本和当前数据。删除卷会同时删除工作区，请保留卷并避免执行 `down -v`。

## 通过 HTTPS 访问

默认只向宿主机的 `127.0.0.1` 发布 Web 端口。容器内部使用 `--container-web` 监听桥接网络。保持该网络专用，避免将其他应用接入。CLI 端口不向宿主机发布。

完成首次登录后，可按[反向代理说明](rust-team.md#替换现有团队服务)配置宿主机的 HTTPS 代理。设置 `export BOUNDLESS_TEAM_ORIGIN=https://notes.example.org`，再用相同构建目标执行 `up -d --no-build --wait team`。使用小写域名，保留原始 Host 和 Origin，代理 WebSocket 并关闭流式响应缓冲。此时容器内的 `29663` 留给 CLI，Web 端口须与它不同。请通过 HTTPS 域名访问和检查 `/mode.json`。
