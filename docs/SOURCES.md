[← TSMusicBot](../README.md) · [Jellyfin](#jellyfin) · [Subsonic](#subsonic) · [YouTube](#youtube) · [Spotify](#spotify)

# 选择和配置音源

## 音源开关

`config.json` 的 `enabledProviders` 数组决定哪些音源可用。默认值为 `["netease", "qq", "bilibili", "youtube", "kugou"]`。Jellyfin 和 Subsonic 均需手动开启。

- 可选值包括 `jellyfin`、`subsonic`、`netease`、`qq`、`bilibili`、`youtube`、`kugou`。`local` 由 `localAudioEnabled` 控制，`spotify` 由 `spotify.enabled` 控制。
- 未启用的音源不会出现在网页搜索栏。聊天命令提示「音源未启用」，搜索接口返回 400，直接请求已关闭的 Subsonic 播放接口会返回 403。
- 未指定平台或默认音源时，按网易云 → QQ → 酷狗 → Jellyfin → Subsonic → B站 → YouTube 的顺序选取第一个已启用的音源。
- **自定义默认音源**。在「设置 → 播放与音质 → 默认音源」选择平台，或在 `data/config.json` 中设置 `"defaultPlatform": "bilibili"`。网页保存后即时生效。留空或指定未启用的平台时会按上述顺序选择。
- 网易云 / QQ 停用时，其内嵌 API 服务（端口 3001 / 3200）**不会启动**
- 示例（Jellyfin 为主、只留网易云备用）：`"enabledProviders": ["jellyfin", "netease"]`（默认音源仍为网易云，点歌用 `-j`、停用网易云，或直接把 `defaultPlatform` 设为 `"jellyfin"`）；示例（纯 Jellyfin）：`"enabledProviders": ["jellyfin"]`
- 注意：重新启用网易云 / QQ 的内嵌 API 服务需要重启机器人；其余音源改动即时生效（WebUI 的 Jellyfin 开关即改此列表）

在「设置 → 音乐平台」连接在线账号。有关 QQ 自动续期、个人音乐账号和音质，请查看[播放指南](USAGE.md#qq-音乐自动续期)。

<a id="jellyfin"></a>

## 可选：Jellyfin 音源

本项目可将自建 [Jellyfin](https://jellyfin.org/) 媒体服务器作为**额外音源**：机器人直接播放你自己音乐库里的文件，不依赖任何在线平台的可用性 / 版权 / 登录状态。该音源**默认关闭**，需要手动启用。

### 启用与连接配置

三种方式任选：

1. **首次安装向导** — 第 3 步即 Jellyfin 连接卡（可跳过，稍后配置）；填写并「保存并继续」会**自动启用**该音源。
2. **WebUI** — 设置 → 音乐平台 → Jellyfin 音乐库（可选）：打开「**启用 Jellyfin 音源**」开关，填写服务器地址、选择认证方式、「测试连接」验证后保存，**保存即时生效，无需重启**。
3. **config.json** — 手动编辑 `jellyfin` 配置块，并把 `"jellyfin"` 加入 `enabledProviders`，然后重启。

两种认证方式：

| 模式 | 填写内容 | 说明 |
|------|---------|------|
| **账号密码**（默认） | `username` + `password` | 以该用户身份登录（`AuthenticateByName`），token 自动持久化、失效自动重登 |
| **API Key** | `apiKey` + `userId` | 使用管理后台生成的 API Key；`userId` 决定使用谁的音乐库 / 收藏 / 歌单 |

```jsonc
// config.json 片段
{
  "jellyfin": {
    "serverUrl": "https://jellyfin.example.com",
    "authMode": "userpass",     // 或 "apikey"
    "username": "music",
    "password": "······",
    "apiKey": "",               // apikey 模式填写
    "userId": ""                // apikey 模式填写
  },
  "enabledProviders": ["netease", "qq", "bilibili", "youtube", "kugou", "jellyfin"]
}
```

> 密码 / API Key 在 WebUI 中**只写不回显**；表单留空表示保持已保存的值不变。

### 功能

- **搜索** — 歌曲 / 专辑 / 歌单，支持翻页「加载更多」；WebUI 统一搜索中 Jellyfin 结果排最前
- **播放** — 懒解析播放地址；默认**原始直传**（不经 Jellyfin 转码），也可选 320/192/128kbps 服务器转码档（设置 → 音质设置）
- **歌词** — 读取 Jellyfin 的歌词接口（内嵌或 .lrc），时间轴同步滚动，`!lyrics` 可用
- **电台 / FM**（`!fm -j` 或首页「Jellyfin 电台」卡片）— 随机取一首**收藏**做种子生成 Instant Mix 歌曲流；没有收藏则回退到最近播放、再回退随机曲目
- **首页区块** — 最近添加（专辑）/ 播放最多 / Jellyfin 收藏 / 我的歌单 / 流派（点流派芯片即播放该流派）
- **播放上报** — 播放开始 / 进度（约 10s 一次）/ 停止会回报给 Jellyfin（`Sessions/Playing` 系列接口），你的 Jellyfin 播放统计（PlayCount、最近播放）保持准确；上报失败不影响播放
- **聊天命令** — 启用后用 `-j` 标志：`!play -j <歌名>`、`!fm -j`、`!artist -j <歌手>`；`!playlist` / `!album` / `!play id <id>` 可直接粘贴 Jellyfin GUID。若把在线音源全部停用、只保留 Jellyfin，不带标志的命令会自动以 Jellyfin 为默认音源

<a id="subsonic"></a>

## 可选：Subsonic 音源

1. 使用具备「机器人管理」权限的账户，在 WebUI 的 **设置 → 音乐平台** 打开 **Subsonic 音乐库**。
2. 填写机器人能访问的地址，例如 `https://music.example.com`。支持反向代理的路径前缀，也可在地址末尾保留 `/rest`。
3. 填写该服务的用户名和密码，点击「测试连接」。测试通过后勾选启用并保存，即时生效。
4. 在搜索结果和「我的歌单」中选择对应音源。也可在 **设置 → 播放与音质 → 默认音源** 选择它。

也可以在 `data/config.json` 的 `subsonic` 中填写 `serverUrl`、`username` 和 `password`，把 `subsonic` 加入 `enabledProviders` 后重启。所有机器人共用同一连接。

仅保存连接信息不会启用音源。关闭音源或更换连接会停止正在播放的 Subsonic 曲目，保留队列。可在「播放与音质」单独选择 Subsonic 的音质。建议使用 HTTPS 和独立的音乐库账号，限制对配置文件和主机进程列表的访问，FFmpeg 的串流地址包含临时生成的认证参数。

TeamSpeak 的 `!search`、`!play`、`!playlist` 和 `!album` 支持用 `-u` 选择 Subsonic。已知曲目、歌单或专辑 ID 时，可以用 `id:<ID>` 指定。使用反向代理时需保留 HTTP Range 请求，以支持串流定位与续播。 [OpenSubsonic API](https://opensubsonic.netlify.app/)

<a id="youtube"></a>

## 可选：YouTube 音源

默认音源列表中包含 YouTube，实际播放需要安装 [yt-dlp](https://github.com/yt-dlp/yt-dlp)。安装后可通过聊天命令 `!play -y <关键词>` 搜索和播放 YouTube 视频的音频流。

### 启用方式（任选其一）

**方式一：项目本地 `bin/` 目录（推荐）**

将 `yt-dlp` 可执行文件放到项目根目录下的 `bin/` 文件夹，程序会优先使用此路径。该目录已被 `.gitignore` 忽略，不会影响代码更新。

```bash
# Windows（PowerShell 或 Git Bash）
mkdir bin
curl -L -o bin/yt-dlp.exe https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe

# Linux / macOS
mkdir -p bin
curl -L -o bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp
chmod +x bin/yt-dlp
```

**方式二：系统级安装（让 `yt-dlp` 在 `PATH` 中可用）**

```bash
# Windows
winget install yt-dlp

# macOS
brew install yt-dlp

# Debian/Ubuntu
sudo apt install yt-dlp

# 通用（Python 环境下）
pip install -U yt-dlp
```

### 验证是否可用

重启机器人程序，在 WebUI 或 `!play -y lofi` 测试搜索。若 `bin/` 和 `PATH` 中都找不到 `yt-dlp`，YouTube 搜索会静默返回空结果（不会影响其他音源），其余功能正常。

### 注意事项

- YouTube 音源通过 `yt-dlp` 本地调用实现，不依赖 API Key，也无需登录
- 播放的是视频的最佳音频流（`bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio`），由 FFmpeg 解码
- 音质由源视频决定，不受音质设置影响
- 受 YouTube 风控/地域限制，部分视频可能无法播放
- `yt-dlp` 更新较频繁，如果播放失败，先尝试升级 `yt-dlp` 到最新版本

<a id="spotify"></a>

## Spotify 音源（实验性）

> **⚠️ 实验性功能，启用前请务必读完本节**
>
> - **需要 Spotify Premium 账号。** 免费账号无法通过 Spotify Connect 输出音频，无法使用本功能。
> - **使用你自己在 Spotify Developer Dashboard 注册的应用（Client ID）。** 本项目**不内置任何共享凭据**，也不会替你代管账号。
> - Spotify 官方并未开放第三方播放的公开授权，本功能处于 **Spotify 服务条款的灰色地带**，是否使用请自行评估，**风险自负**。
> - 该音源**默认关闭**（`spotify.enabled = false`），需要手动开启并完成授权。
> - 这**不是** YouTube 那样的「免登录回退音源」，而是**真正的 Spotify 音频**，必须有 Premium 才能出声；音频链路依赖第三方开源解码器（librespot / go-librespot），本项目仅在本地作为独立子进程调用，**播放效果不做保证**，也未在本仓库端到端测试。

### 工作原理（简述）

1. `librespot`（Rust）或 `go-librespot`（Linux）作为**独立子进程**登录 Spotify Connect 并解码音频，输出原始 **PCM**。
2. 本项目用内置 **ffmpeg** 把 PCM 重采样到 **48kHz**。
3. 重采样后的音频接入**现有的 Opus 编码 / 发送管线**（与其它音源共用），推送到 TeamSpeak。
4. 歌名、歌手、封面等**元数据来自 Spotify Web API**。

### 平台矩阵

后端由配置项 `spotify.backend` 决定，可选 `auto`（默认）/ `go-librespot` / `librespot`：

| 平台 | 默认后端（`auto`） | 说明 |
|------|------|------|
| Windows | `librespot`（Rust） | 不支持 go-librespot（FIFO 仅限 POSIX，且官方无 Windows 资产） |
| Linux / Docker | `go-librespot`（可回退 `librespot`） | `auto` 优先 go-librespot，未检测到时自动改用 librespot |
| macOS | `librespot`（Rust） | 与 Windows 同，仅支持 Rust 版 |

> `auto` 会按平台与二进制可用性自动选择：优先 `go-librespot`（若可用），否则 `librespot`。若显式指定 `go-librespot` 或 `librespot` 但对应二进制不存在，则该音源保持不可用。

### 获取二进制

程序会先在项目根目录的 `bin/` 中查找，找不到再回退到系统 `PATH`。`bin/` 已被 `.gitignore` 忽略，不影响代码更新。

**Rust librespot（librespot-org，全平台）** — 官方**没有预编译发布包**，需自行获取（任选其一）：

```bash
# 方式 1：用 Cargo 编译安装（需要 Rust 工具链）
cargo install librespot

# 方式 2（Windows）：scoop / choco
scoop install librespot        # 或：choco install librespot

# 方式 3：把可执行文件放到项目 bin/ 目录
#   Windows:      bin/librespot.exe
#   Linux/macOS:  bin/librespot
```

或直接把 `librespot` 加入系统 `PATH`。

**go-librespot（仅 Linux）** — 官方仅提供 **Linux** 预编译资产：

```bash
# 从 Release 页下载对应架构的二进制：
#   https://github.com/devgianlu/go-librespot/releases
# 放到项目 bin/ 目录（或加入系统 PATH）：
#   bin/go-librespot
```

> **Windows 不支持 go-librespot**：它依赖 POSIX FIFO（`mkfifo`），官方也只发布 Linux 资产。Windows / macOS 请使用 Rust `librespot`。

### 注册 Spotify 开发者应用 + 回调地址

1. 打开 [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)，新建一个应用，记下 **Client ID**。
2. 在应用设置里添加 **Redirect URI（回调地址）**，精确填写：

   ```
   http://127.0.0.1:<webPort>/api/spotify/callback
   ```

   其中 `<webPort>` 与本项目设置里的 Web 端口一致（默认 `3000`，即 `http://127.0.0.1:3000/api/spotify/callback`）。回调路径必须精确为 `/api/spotify/callback`。
3. 本项目使用 **Authorization Code + PKCE** 流程，**不需要 Client Secret**（配置里的 `clientSecret` 可留空）。
4. 授权时请求的权限范围（scope）：

   ```
   streaming user-read-playback-state user-modify-playback-state user-read-currently-playing playlist-read-private
   ```

### 启用步骤

1. 进入**设置页**的「连接 Spotify」卡片。
2. 填入 **Client ID**、选择**后端**（`auto` / `go-librespot` / `librespot`）、打开**开关**。
3. 点击**保存**。
4. 点击「**连接 Spotify**」，在弹出的 Spotify 页面完成 **OAuth 授权**。

> 仅当 **`enabled = true`** + **已完成 OAuth 授权** + **检测到可用的后端二进制** 三者同时满足时，Spotify 音源才可播放。任一条件不满足，该音源保持**不可用**（点播会被跳过，播放队列照常前进，不影响其它音源）。

对应的配置块（`data/config.json`）：

```json
{
  "spotify": {
    "enabled": false,
    "backend": "auto",
    "clientId": "",
    "clientSecret": "",
    "deviceName": "TSMusicBot",
    "bitrate": 320
  }
}
```

OAuth 相关端点：`/api/spotify/login`、`/api/spotify/callback`、`/api/spotify/status`。

### 许可与来源

- **go-librespot** 采用 **GPL-3.0** 许可。本项目**仅将其作为独立子进程调用**（mere aggregation / 独立聚合），**不链接、不打包**其代码，因此**不影响本项目自身的 MIT 许可**。
  - 源码与许可：<https://github.com/devgianlu/go-librespot>（GPL-3.0；如需其对应源码请前往该仓库获取 —— source offer）。
- **Rust librespot** 采用 **MIT** 许可：<https://github.com/librespot-org/librespot>。

### 故障排查

| 现象 | 处理 |
|------|------|
| 提示「未检测到 librespot / go-librespot」 | 检查项目 `bin/` 目录里是否放了可执行文件，或该命令是否在系统 `PATH` 中；Rust 版可用 `cargo install librespot` 安装 |
| 提示「未授权 / 需要连接 Spotify」 | 在设置页「连接 Spotify」卡片点击「连接 Spotify」完成 OAuth 授权 |
| Windows 上无法使用 go-librespot | 属预期行为（FIFO 仅限 POSIX，官方无 Windows 资产）；请把 `backend` 设为 `librespot` 或 `auto` |
| 完全没有声音 | 确认账号为 **Spotify Premium**；免费账号无法通过 Spotify Connect 输出音频 |

### 已知限制

- 在多租户/共享主机上，librespot 通过命令行参数接收访问令牌，同机其他本地进程理论上可读取（令牌约 1 小时有效，需本地访问权限）。
- Spotify 连续播放（gapless spotify→spotify）时，网页进度条的"已播放时间"可能不准确（以后端上报的播放进度为准）。
- 运行多个启用 Spotify 的 bot 时，若两个 bot 的 id 端口哈希发生冲突（同一 % 1000 桶），第二个 go-librespot 边车会因端口占用而启动失败、该 bot 的 Spotify 不可用（后续将改为按需分配空闲端口）。
- **一个 Spotify Premium 账号只支持「一路」正在播放的音频流**。因此若要同时运行**多个**启用 Spotify 的 bot 并让它们各自独立播放，必须为**每个 bot 配置独立的 Spotify 账号**。在 Rust（librespot）后端上，本机制已把播放控制（暂停/继续/跳转）限定到 bot 自己的设备，并在读取播放状态时忽略其它设备的状态，以避免多 bot 之间互相抢占、来回抖动（cross-control/thrash）；但受 Spotify 平台限制，**共用同一账号无法实现多路同时播放**（第二个 bot 开始播放会夺走该账号唯一的活跃会话）。go-librespot 后端为每个边车独立的本地 REST API，不受此账号级抢占影响。
