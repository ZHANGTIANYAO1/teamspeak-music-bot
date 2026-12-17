[← TSMusicBot](../README.md) · [升级](UPGRADE.md) · [首次配置](USAGE.md#首次配置) · [故障排查](ADMIN.md#常见问题)

# 安装与启动

| 环境 | 安装方式 |
| --- | --- |
| Windows | [一键部署](#windows)，预先安装 22.12 或更高的 Node.js 22.x |
| Linux 服务器 | [Docker Compose](#docker)，镜像包含 Node.js、FFmpeg 和 Opus |
| Linux 常驻服务 | [安装脚本与 systemd](#linux) |
| macOS 或开发环境 | [从源码构建](#source) |

启动后打开 [WebUI](http://localhost:3000)，[创建管理员和第一个机器人](USAGE.md#首次配置)。如果 TeamSpeak 频道要求语音加密，请查看[加密选项](#频道语音加密)。

<a id="windows"></a>

## Windows 一键部署

先装好 Node.js，其余依赖（含内置 FFmpeg）全部自动安装。

```
1. 安装 Node.js 22.x（至少 22.12）
2. 下载或 clone 本项目
3. 双击 scripts\setup.bat      （安装依赖并构建，不含 Node.js 本身）
4. 双击 scripts\start.bat      （启动机器人）
5. 浏览器打开 http://localhost:3000
```

> 推荐安装 [Node.js](https://nodejs.org/) 22.x（最低 22.12）。若未安装，`setup.bat` 会给出下载地址并退出。
>
> `setup.bat` 会安装依赖和内置 FFmpeg，准备原生模块并构建项目。以后双击 `start.bat` 即可启动。
>
> 不支持 Node.js 20（[相关问题 #152](https://github.com/ZHANGTIANYAO1/teamspeak-music-bot/issues/152)）。Node.js 24 及以上版本可能需要 Python 和 C++ 构建工具。更换 Node.js 大版本后，请重跑 `setup.bat`，详见[原生模块常见问题](ADMIN.md#常见问题)。

<a id="source"></a>

## 从源码构建

准备一个 TeamSpeak 服务器和 [Node.js](https://nodejs.org/)。推荐使用 22.x（至少 22.12）。也支持 Node.js 24 及以上版本，可能需要本地编译原生模块。
FFmpeg **已自动内置**，无需手动安装。

```bash
# 下载项目
git clone https://github.com/ZHANGTIANYAO1/teamspeak-music-bot.git
cd teamspeak-music-bot

# 安装依赖
npm install
cd web && npm install && cd ..

# 构建
npm run build

# 启动
npm start
```

打开浏览器访问 **http://localhost:3000**，按照设置向导完成配置。

<a id="docker"></a>

## Docker Compose

需要 Docker 和 Docker Compose v2。默认从 GitHub Container Registry（GHCR）拉取预构建镜像，镜像已包含 Node.js、FFmpeg 和 Opus 编码器。

```bash
git clone https://github.com/ZHANGTIANYAO1/teamspeak-music-bot.git
cd teamspeak-music-bot/scripts/docker
docker compose up -d
```

打开浏览器访问 **http://localhost:3000**

<details>
<summary>Docker 详细说明</summary>

- 默认使用 `host` 网络模式，机器人可直接连接局域网 TS3 服务器
- 数据持久化在 Docker 命名卷 `tsmusicbot-data` 中（数据库、Cookie、日志）
- 内置健康检查（`/api/health`），支持 Docker 自动重启

```bash
docker logs -f tsmusicbot          # 查看日志
docker compose down                # 停止
docker compose pull && docker compose up -d   # 更新预构建镜像
```

如果 TS3 服务器在其他机器上，编辑 `docker-compose.yml`：
```yaml
# 将 network_mode: host 替换为：
ports:
  - "3000:3000"
```

</details>

### 无法访问 GHCR 时部署

**离线导入发布镜像。** 在能访问 GHCR 的机器上拉取项目官方发布镜像并导出。下面以 `1.17.0` 和 `linux/amd64` 为例，请选择所需发布版本以及部署服务器的架构（`linux/amd64` 或 `linux/arm64`）。Git 发布标签带 `v`，镜像标签不带 `v`。

```bash
image=ghcr.io/zhangtianyao1/teamspeak-music-bot:1.17.0
docker pull --platform linux/amd64 "$image"
docker image save -o tsmusicbot-1.17.0.tar "$image"
```

将归档和同版本的 `scripts/docker/docker-compose.yml` 复制到部署服务器。在 Compose 文件中把 `image:` 改为上面导入的完整镜像名和标签，然后在该文件所在目录运行：

```bash
docker image load -i tsmusicbot-1.17.0.tar
docker compose config --images
docker compose up -d --pull never
```

升级时导入新版本的镜像并更新 `image:` 的标签，再在同一部署目录运行启动命令，以继续使用现有的数据卷。

**从发布源码本地构建。** 若部署机可以访问构建依赖但无法访问 GHCR，可下载或克隆对应发布标签的源码。在 `scripts/docker/docker-compose.yml` 中把 `image:` 替换成下列配置，保持它位于 `services.tsmusicbot` 下：

```yaml
    build:
      context: ../..
      dockerfile: scripts/docker/Dockerfile
```

进入源码的 `scripts/docker` 目录，运行 `docker compose up -d --build`。构建需要获取 `node:22-slim` 基础镜像，以及 Dockerfile 使用的 apt、npm 和原生依赖下载源。升级时切换到所需的新发布标签并重新构建。

<a id="linux"></a>

## Linux 安装脚本

Linux 下有两个脚本，按需二选一：

| | `scripts/install.sh`（一键安装 + 系统服务） | `scripts/setup.sh`（只安装构建） |
|---|---|---|
| 适合 | 想开箱即用、开机自启的服务器 | 想自己决定怎么常驻（screen / tmux / pm2 / 自写服务）的用户，或 macOS |
| Node.js | 没有或版本过低时**自动安装 Node 22 LTS**（apt / yum / pacman） | **不会安装**，请先安装 Node.js 22.x（至少 22.12）或 24 及以上 |
| 系统依赖 | 自动安装构建工具（和 FFmpeg，作为内置 FFmpeg 的后备） | 不安装，只提示 |
| 安装位置 | 构建后复制到 `/opt/tsmusicbot`（重装时保留 `data/`） | 就在当前项目目录 |
| 系统服务 | 自动配置 systemd 服务 `tsmusicbot` 并开机自启 | **不配置服务**，完成后自己 `npm start` |
| 需要 root | 是（`sudo`） | 否 |

两者共用同一套安装逻辑：`install.sh` 会调用 `setup.sh` 完成依赖安装、国内网络镜像切换、原生模块校验和构建，然后再复制文件、配置服务。

**一键安装 + systemd 服务：**

```bash
chmod +x scripts/install.sh
sudo ./scripts/install.sh
# 之后：systemctl status|restart|stop tsmusicbot，日志：journalctl -u tsmusicbot -f
```

**只安装构建（不装 Node、不配服务）：**

```bash
bash scripts/setup.sh
npm start
```

## 频道语音加密

如果 TeamSpeak 服务器强制启用语音加密，或服务器按频道设置且机器人的目标频道启用了语音加密，请设置 `TEAMSPEAK_ENCRYPTED_VOICE=1` 并重启。此选项对同一进程中的所有机器人生效，切换频道后也继续发送加密语音。请确认这些机器人使用的服务器和频道均支持该模式。

- **Docker**：镜像已包含加密语音支持。在 Compose 的 `services.tsmusicbot.environment` 列表中取消注释或添加 `- TEAMSPEAK_ENCRYPTED_VOICE=1`，然后执行 `docker compose up -d`。
- **源码安装**：安装依赖后，在项目根目录运行 `npm run enable:encrypted-voice`。随后在启动环境中设置变量。Linux 或 macOS 可运行 `TEAMSPEAK_ENCRYPTED_VOICE=1 npm start`。PowerShell 可先运行 `$env:TEAMSPEAK_ENCRYPTED_VOICE = "1"`，再运行 `npm start`。重新安装依赖后需再次运行补丁命令。
