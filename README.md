<p align="center">
  <img src="web/public/icon-192.png" width="76" alt="TSMusicBot 音符图标">
</p>

<h1 align="center">TSMusicBot</h1>

<p align="center"><strong>在 TeamSpeak 3 / 6 频道里一起听歌</strong><br>
在聊天里点歌，用手机排队，在网页看歌词。一个服务可以管理多个机器人，各自独立播放。</p>

<p align="center">
  <a href="https://github.com/ZHANGTIANYAO1/teamspeak-music-bot/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/ZHANGTIANYAO1/teamspeak-music-bot?label=Release&amp;color=335eea"></a>
  <a href="docs/INSTALL.md#docker"><img alt="Docker amd64 和 arm64" src="https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ed?logo=docker&amp;logoColor=white"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/License-MIT-26845b"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> · <a href="#点歌命令">点歌命令</a> · <a href="#音源">音源</a> · <a href="#截图">截图</a> · <a href="docs/UPGRADE.md">升级</a> · <a href="docs/API.md">API</a> · <a href="CHANGELOG.md">更新日志</a>
</p>

[![浅色桌面控制台，显示正在播放的曲目、私人 FM、推荐歌单和底部播放栏](docs/images/webui-dashboard-light.png)](docs/images/webui-dashboard-light.png)

## 快速开始

准备一个能加入的 TeamSpeak 服务器。下面任选一种方式启动机器人服务。

| 环境 | 推荐方式 |
| --- | --- |
| Linux 服务器 / NAS | 使用下方 Docker Compose 命令，镜像已包含 FFmpeg 和 Opus |
| Windows | 安装 [Node.js](https://nodejs.org/) 22.x（至少 22.12），[下载源码](https://github.com/ZHANGTIANYAO1/teamspeak-music-bot/releases/latest) 并解压，依次双击 `scripts\setup.bat` 和 `scripts\start.bat` |
| macOS / 开发环境 | [从源码构建](docs/INSTALL.md#source)，支持 Node.js 22.x（至少 22.12）或 24 及以上 |
| Linux 常驻服务 | [使用 systemd 安装脚本](docs/INSTALL.md#linux) |

### Docker Compose

```bash
git clone https://github.com/ZHANGTIANYAO1/teamspeak-music-bot.git
cd teamspeak-music-bot/scripts/docker
docker compose up -d
```

Compose 默认使用主机网络，数据保存在命名卷中。需要端口映射、离线部署或本地构建时，查看 [Docker 部署说明](docs/INSTALL.md#docker)。

### 首次配置

1. 在运行机器人的电脑上打开 [控制台](http://localhost:3000)，创建首个管理员。远程部署时将 `localhost` 换成服务器地址。
2. 打开 **设置 → 机器人 → 创建新实例**，填写名称、昵称、服务器地址和语音端口（默认 `9987`）。默认频道可以用名称或 ID 指定。
3. 点击「创建」。若尚未连接，点击「启动」。在 TeamSpeak 里找到机器人，进入同一频道。
4. 在频道文字聊天中发送 `!search 夜航`，从结果里挑一首，发送 `!play #1` 播放第一项。想把下一首加到队尾，发送 `!add 歌名`。

> [!TIP]
> 机器人已进频道却听不到音乐？管理员打开 **设置 → 机器人 → 房间播放设置与诊断 → 检查播放状态**，查看音源、解码和语音帧。还可以[发送测试音](docs/ADMIN.md#无声排查)。

## 点歌命令

| 想做什么 | 在 TeamSpeak 中发送 |
| --- | --- |
| 搜索并立即播放 | `!play 歌名` 或 `!p 歌名` |
| 选定版本再播放 | `!search 歌名`，然后 `!play #2` |
| 保留队列，把歌曲加到末尾或下一首 | `!add 歌名` 或 `!pn 歌名` |
| 加载歌单或专辑 | `!playlist 歌单链接` 或 `!album 专辑名` |
| 查看当前曲目、歌词或队列 | `!now` · `!lyrics` · `!queue` |
| 暂停、继续、切歌、投票跳过 | `!pause` · `!resume` · `!next` · `!vote` |
| 查看本机已启用的音源和命令 | `!help` |

默认情况下，`!play` 在新歌开始播放后替换队列，`!stop` 停止并清空队列。可在「设置 → 播放与音质」更改直接点歌的队列行为。[全部命令与权限](docs/USAGE.md#teamspeak-文字命令)

## 音源

默认从网易云音乐点歌。可在「设置 → 播放与音质」选择默认音源，也可以只为这一次点歌加上平台标志。

| 音源 | 默认状态 | 示例或配置 |
| --- | --- | --- |
| 网易云音乐 · QQ 音乐 · 酷狗音乐 | 开启 | `!play -n 歌名` · `!play -q 歌名` · `!play -k 歌名` |
| 哔哩哔哩 | 开启 | `!play -b 关键词`，也能粘贴视频链接 |
| YouTube | 已列入默认音源，需要另装 [yt-dlp](docs/SOURCES.md#youtube) | `!play -y 关键词` |
| 本地音视频 | 开启，可在设置中关闭 | 把文件拖到搜索页，只播放音轨 |
| [Jellyfin](docs/SOURCES.md#jellyfin) | **关闭** | 连接自建音乐库后使用 `!play -j 歌名` |
| [Subsonic / OpenSubsonic](docs/SOURCES.md#subsonic) | **关闭** | 连接 Navidrome 等音乐库后使用 `!play -u 歌名` |
| [Spotify](docs/SOURCES.md#spotify) | **关闭，实验性** | 需要 Premium、开发者应用和对应的播放后端 |

在线平台的个人歌单和受限曲目取决于账号权限。可在 **设置 → 音乐平台** 登录或连接音乐库。新增的 Subsonic 音源须勾选启用并保存，升级不会自动开启。[音源开关和优先级](docs/SOURCES.md#音源开关)

## 截图

<table>
  <tr>
    <td width="36%" align="center" valign="top">
      <a href="docs/images/webui-mobile-search.png"><img src="docs/images/webui-mobile-search.png" width="100%" alt="手机搜索页，可按平台筛选并将歌曲加入队列"></a>
      <br><strong>手机点歌</strong><br>切换音源，播放或加入队列。
    </td>
    <td width="64%" align="center" valign="top">
      <a href="docs/images/webui-lyrics-dark.png"><img src="docs/images/webui-lyrics-dark.png" width="100%" alt="深色歌词页，展示专辑封面和当前歌词"></a>
      <br><strong>全屏歌词</strong><br>查看当前曲目与同步歌词。<br><br>
      <a href="docs/images/webui-subsonic-settings-dark.png"><img src="docs/images/webui-subsonic-settings-dark.png" width="100%" alt="音乐平台设置中的 Subsonic 地址、连接测试和启用开关"></a>
      <br><strong>自建音乐库</strong><br>测试连接后，按需启用。
    </td>
  </tr>
</table>

### v1.18 新功能

| 房间设置与播放诊断 | 智能歌单 |
| --- | --- |
| [![检查语音发送和解码状态，示例房间已手动开启三项可选功能](docs/images/room-diagnostics.png)](docs/images/room-diagnostics.png) | [![从共享清单筛选歌手，生成歌单](docs/images/smart-playlists.png)](docs/images/smart-playlists.png) |

截图来自实际网页，使用演示数据和示例封面。点击图片查看原图。图中的播放选项已手动启用。

**公平点歌、自动续播和响度均衡默认全部关闭，升级后也不会自动开启。** 在「设置 → 机器人」展开对应实例的房间设置，按需分别启用并保存。[查看适用范围和示例](docs/USAGE.md#房间播放设置)

- **想让每个人都能点到歌**，开启公平点歌后用 `!add` 排队。即使前一位听众加了一整张专辑，下一位也能在下一轮听到自己点的歌。
- **希望点歌结束后继续有音乐**，为房间指定一份共享清单。主动停止不会触发续播。
- **不同音源音量差异大**，可开启响度均衡。从下次 FFmpeg 解码起生效，不影响 Spotify 直通音频。
- **搜索时只看到部分平台的结果**，可以查看各音源的耗时和结果数，只重试失败或超时的音源。
- **想找回今晚听过的歌**，打开「播放历史 → 本场回顾」。也可以按歌手、音源和最近播放时间[生成智能歌单](docs/USAGE.md#听歌回顾与智能歌单)。

## 多人一起听

- **临时请朋友管理播放时**，管理员可在「设置 → 用户与权限」为成员授予指定机器人的[临时 DJ 权限](docs/ADMIN.md#临时-dj)，到期自动失效。

- **朋友临时点歌时**，请管理员在「设置 → 用户与权限」开启[游客模式](docs/ADMIN.md#游客模式)，选择游客可访问的机器人并设置权限。游客默认只能把歌曲加到队尾。若要允许游客上传音频或从视频提取音轨，还需勾选「上传本地音频」并保存。新安装和从旧版升级时，上传权限默认关闭。
- **多个频道同时听歌时**，为各频道创建独立实例，各自维护队列、音量和播放模式。分享 `/bot/<机器人ID>` 可固定界面中的机器人，实际访问范围由权限控制；在「设置 → 机器人 → 公开访问地址」填写站点根地址后，支持 [OpenProtocol](https://github.com/Dr1mH4X/tsclient-rs/blob/master/docs/open-protocol.md) 的客户端（如 [FlSpeak](https://github.com/Dr1mH4X/FlSpeak)）可直接发现命令补全与机器人面板入口。
- **聊天时想听清人声**，可在「设置 → 播放与音质」开启语音闪避。也可让机器人在频道无人时自动暂停。两项默认关闭。
- **想下次接着听**，可开启「保存/加载播放清单」，用 `!save 周末` 保存共享清单，`!load 周末` 加载。重启可从当前曲目开头恢复。[播放指南](docs/USAGE.md#播放队列与上传)

### 频道语音加密

仅在需要时设置 `TEAMSPEAK_ENCRYPTED_VOICE=1`。它对同一进程的全部机器人生效，不会随频道自动切换。Docker 镜像已预装支持，源码安装需先运行 `npm run enable:encrypted-voice`。[完整步骤](docs/INSTALL.md#频道语音加密)

## 文档与支持

| 需要帮助 | 文档 |
| --- | --- |
| 安装或迁移 | [安装](docs/INSTALL.md) · [升级与迁移](docs/UPGRADE.md) · [更新日志](CHANGELOG.md) |
| 账号、播放和接入 | [使用指南](docs/USAGE.md) · [音乐平台](docs/SOURCES.md) · [REST API](docs/API.md) |
| 运行与排错 | [配置文件](docs/ADMIN.md#配置文件) · [反向代理](docs/ADMIN.md#反向代理部署注意事项) · [常见问题](docs/ADMIN.md#常见问题) |
| 参与开发 | [项目架构和测试](docs/DEVELOPMENT.md) · [提交 PR](docs/DEVELOPMENT.md#参与贡献) · [项目致谢](docs/DEVELOPMENT.md#致谢) |

[反馈问题](https://github.com/ZHANGTIANYAO1/teamspeak-music-bot/issues/new) 时请附上版本、部署方式、TS3 或 TS6、音源、复现步骤和错误码。请先移除密码、Cookie、API Key 和带认证参数的链接。

[MIT 许可证](LICENSE) · 界面设计参考 [YesPlayMusic](https://github.com/qier222/YesPlayMusic)，TS6 兼容性参考 [NeteaseTSBot](https://github.com/yichen11818/NeteaseTSBot)。
