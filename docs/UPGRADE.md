[← TSMusicBot](../README.md) · [安装](INSTALL.md) · [权限与配置](ADMIN.md) · [版本记录](../CHANGELOG.md)

# 升级与迁移

升级前先停服并备份 `data/` 或 Docker 数据卷。确认备份可读，再按安装方式更新。首次从早期版本升级时，请先查看[旧版迁移](#旧版迁移)。

## 升级到 v1.18.1

**新安装和从旧版升级时，游客上传默认关闭。** 旧配置中的「添加到队列末尾」保持原值，不再同时允许上传文件。缺少 `guestMode.permissions.uploadLocalAudio` 或值不是布尔值 `true` 时，游客不能上传。

如需继续允许游客上传音频或视频提取音轨，请确认「设置 → 播放与音质 → 本地音频播放」已开启，再到「设置 → 用户与权限 → [游客模式](ADMIN.md#游客模式)」勾选「上传本地音频」并保存。播放和入队仍按各自权限控制。

只有管理员可修改游客策略。使用非管理员账号调用 `POST /api/bot/settings` 时，请省略整个 `guestMode` 字段，否则整次请求会返回 403，其他设置也不会保存。

手动编辑配置时，请为 `guestMode.enabled` 和 `localAudioEnabled` 使用布尔值。字符串（如 `"true"`）和数字不会开启这些功能。旧配置未设置 `localAudioEnabled` 时仍使用原默认值。

## 升级到 v1.18.0

- 新安装和从 v1.17.0 升级时，[公平点歌、自动续播、响度均衡](USAGE.md#房间播放设置)都默认关闭，按机器人分别保存。原有播放模式和音源开关保持不变。
- 启动时 SQLite 自动创建房间设置、临时 DJ 和智能歌单规则表，并为历史记录增加曲目时长。旧记录保留，缺失的时长默认为 0。
- 保存和加载清单时会检查成员能否访问目标机器人。追加清单需要队列权限，替换清单还需播放控制权限。可在[临时 DJ](ADMIN.md#临时-dj)中按需限时授权。

## 升级到 v1.17.0

- 播放历史自动添加排序字段和索引，旧记录保留。历史页按机器人、音源和歌曲去重。
- 默认音源列表保持不变。要连接自建库，请查看 [Subsonic](SOURCES.md#subsonic)。
- 语音加密按需开启。源码安装如已启用该选项，更新依赖后、启动前重新运行 `npm run enable:encrypted-voice`。[安装说明](INSTALL.md#频道语音加密)

## 按安装方式更新

### Windows 用户

```
1. 在运行机器人的窗口按 Ctrl+C 停止服务
2. Git 安装在项目目录执行 git pull。压缩包安装请解压新版本并迁移已备份的 data 目录
3. 双击 scripts\setup.bat 重新安装依赖并构建
4. 双击 scripts\start.bat 启动
```

### 手动安装用户（所有系统）

```bash
# 停止当前运行的机器人（Ctrl+C 或 kill 进程）

# 拉取最新代码
git pull

# 重新安装依赖（如有新增依赖）
npm install
cd web && npm install && cd ..

# 重新构建
npm run build

# 启动
npm start
```

### Docker 用户

```bash
cd scripts/docker

# 拉取预构建镜像并重新启动
docker compose pull && docker compose up -d
```

> 数据（数据库、Cookie、日志）保存在 Docker 命名卷 `tsmusicbot-data` 中，更新不会丢失。

### Linux systemd 用户

若使用项目的 `scripts/install.sh` 安装，请在原始源码目录中更新。服务实际从 `/opt/tsmusicbot` 运行，只在源码目录构建不会更新已安装的文件。重装前请备份 `/opt/tsmusicbot/data/` 和自定义服务配置。

```bash
sudo systemctl stop tsmusicbot
git pull
sudo bash scripts/install.sh
systemctl status tsmusicbot
```

安装脚本会重新生成服务文件并重启服务。使用语音加密时，请在 `/opt/tsmusicbot` 下重新执行补丁命令，确认服务环境仍包含 `TEAMSPEAK_ENCRYPTED_VOICE=1` 后重启。

## 旧版迁移

### 从旧版 TeamSpeak 依赖迁移

> **⚠️ 从使用 `@honeybbq/teamspeak-client 0.1.x` 的旧版本升级时的重要变更**
>
> 历史版本曾将底层 TeamSpeak 协议库升级到 `0.2.x` 并移除了内置的 TS6 兼容层，改用库自带的通用 `clientinit` 协议。这涉及一次**数据库迁移**：
>
> **旧的身份（identity）不兼容新的加密握手路径。** `0.1.0` 版本的库在生成 TS 客户端身份时存在 P-256 公钥 DER 编码错误，该 bug 在 `0.1.1` 中由本项目维护者 [ZHANGTIANYAO1](https://github.com/HoneyBBQ/teamspeak-js/pull/5) 修复并合并到上游。`0.1.0` 生成的身份与 `0.2.x` 修复后的握手路径**不兼容**：升级后用旧身份连接会卡在 `received initivexpand2` 直到 15 秒超时。
>
> **解决办法**：升级后清空受影响机器人的 `identity` 字段，下次启动时程序会自动生成新身份并持久化。
>
> ```bash
> # 对每个需要迁移的机器人执行（替换 <bot-id> 为实际 UUID）：
> python -c "import sqlite3; db=sqlite3.connect('data/tsmusicbot.db'); \
>   db.execute(\"UPDATE bot_instances SET identity=NULL WHERE id='<bot-id>'\"); \
>   db.commit()"
>
> ```
>
> **影响范围**：
> - ✅ TS3 服务器 + 旧身份：在多数情况下仍可正常工作（TS3 对 legacy 编码更宽容），可选择不清空
> - ❌ TS6 服务器 + 旧身份：**必须**清空身份才能连接
> - ⚠️ 清空身份后，TS 服务器会把机器人识别为**全新的客户端**。之前手动赋予机器人的**服务器组需要用新 UID 重新授予一次**，之后每次重启都会自动保留
>
> **如何判断是否需要迁移**：如果你是全新安装，或者你的机器人数据库中 `identity` 字段已经是空的，则**无需任何操作**。完成上述步骤后，按下面对应的系统升级步骤执行即可。

<a id="provider-migration"></a>

### 关于 enabledProviders 音源开关（v1.10.0 起）

v1.10.0（[PR #123](https://github.com/ZHANGTIANYAO1/teamspeak-music-bot/pull/123)）引入 `enabledProviders` 音源开关与可选的 Jellyfin 音源。当前默认值为 `["netease", "qq", "bilibili", "youtube", "kugou"]`——**与旧版行为一致**，从更早版本升级**无需任何操作**，在线音源照常可用；Jellyfin 需要手动开启（详见 [可选：Jellyfin 音源](SOURCES.md#jellyfin)）。

> ⚠️ **仅影响短暂运行过 v1.10.0 初版的用户**：该版本曾把默认音源设为 Jellyfin-only。如果你在那段时间保存过设置，`data/config.json` 中可能被写入了 `"enabledProviders": ["jellyfin"]`，升级后在线音源会保持停用。修复方法：把在线音源加回列表（或直接删除该字段以使用默认值），重启机器人（网易云 / QQ 的内嵌 API 服务需要重启才会启动）：
>
> ```json
> "enabledProviders": ["netease", "qq", "bilibili", "youtube", "kugou", "jellyfin"]
> ```

<a id="web-auth"></a>

### 从 WebUI 无鉴权版本升级（重要）

从无鉴权旧版本升级后，**WebUI 必须先创建管理员账号才能使用**。所有 `/api/*` 端点（除少量公共白名单）和 `/ws` 现在都需要登录。

**升级行为**：

- 启动时数据库自动迁移：新增 `users`、`sessions`、`user_audit` 三张表；旧的 `bot_instances`、`play_history` 数据**完全保留**。
- 第一次打开 WebUI 自动跳转到 `/first-run` 引导创建首位管理员（角色固定为 `admin`）。
- 之后访问任何页面都会校验登录态，未登录跳转 `/login`。

**会话与 Cookie**：

- 登录态保存 7 天，每次请求滚动续期（活跃用户不会被踢出）。
- 同一账号最多保持 10 个并发会话（超过自动剔除最旧的）。
- Cookie 设置为 `HttpOnly; SameSite=Lax`，HTTPS 部署需配合 `trustProxy: true`（详见 [反向代理部署注意事项](ADMIN.md#反向代理部署注意事项)）。

[账户、游客权限和登录问题](ADMIN.md#账户与权限) · [TeamSpeak 管理命令权限](USAGE.md#命令权限)
