<template>
  <div class="settings-page">
    <button class="back-btn" @click="$router.back()">
      <Icon icon="mdi:arrow-left" />
      返回
    </button>
    <header class="settings-header">
      <div class="settings-eyebrow">偏好与管理</div>
      <h1 class="page-title">设置</h1>
      <p class="settings-intro">从个人偏好到机器人管理，在这里找到你需要的设置。</p>
    </header>

    <div class="settings-layout">
      <aside class="settings-sidebar">
        <div class="settings-nav-label">设置分类</div>
        <nav class="settings-nav" aria-label="设置分类">
          <button
            v-for="category in visibleCategories"
            :key="category.id"
            type="button"
            class="settings-nav-item"
            :class="{ active: activeCategory === category.id }"
            :aria-current="activeCategory === category.id ? 'page' : undefined"
            aria-controls="settings-content"
            @click="selectCategory(category.id)"
          >
            <Icon :icon="category.icon" class="settings-nav-icon" aria-hidden="true" />
            <span class="settings-nav-copy">
              <span class="settings-nav-title">{{ category.title }}</span>
              <span class="settings-nav-description">{{ category.summary }}</span>
            </span>
            <Icon icon="mdi:chevron-right" class="settings-nav-arrow" aria-hidden="true" />
          </button>
        </nav>
      </aside>

      <div id="settings-content" class="settings-content" aria-labelledby="category-title">
        <header ref="categoryHeader" class="category-header" tabindex="-1">
          <span class="category-icon"><Icon :icon="currentCategory.icon" aria-hidden="true" /></span>
          <div>
            <h2 id="category-title">{{ currentCategory.title }}</h2>
            <p>{{ currentCategory.description }}</p>
          </div>
        </header>

    <!-- Theme Toggle -->
    <section class="settings-section" v-show="activeCategory === 'appearance'">
      <h2 class="section-title">外观</h2>
      <div class="setting-row">
        <div class="setting-label">
          <Icon icon="mdi:theme-light-dark" class="setting-icon" />
          主题模式
        </div>
        <div class="theme-options" role="group" aria-label="主题模式">
          <button class="theme-toggle" :aria-pressed="store.themePreference === 'system'" @click="store.setThemePreference('system')"><Icon icon="mdi:monitor" />跟随系统</button>
          <button class="theme-toggle" :aria-pressed="store.themePreference === 'dark'" @click="store.setThemePreference('dark')"><Icon icon="mdi:weather-night" />深色</button>
          <button class="theme-toggle" :aria-pressed="store.themePreference === 'light'" @click="store.setThemePreference('light')"><Icon icon="mdi:weather-sunny" />浅色</button>
        </div>
      </div>
      <div class="accent-setting">
        <h3 class="accent-title"><Icon icon="mdi:palette-outline" aria-hidden="true" />主题色</h3>
        <p class="accent-hint">选择按钮、选中状态和进度条的强调色，支持预设颜色或自定义色值。</p>
        <div class="accent-presets" role="group" aria-label="预设主题色">
          <button
            v-for="preset in ACCENT_PRESETS"
            :key="preset.color"
            type="button"
            class="accent-preset"
            :class="{ selected: store.accentColor === preset.color }"
            :aria-pressed="store.accentColor === preset.color"
            :aria-label="preset.name"
            @click="chooseAccent(preset.color)"
          >
            <span class="accent-swatch" :style="{ background: preset.color, color: accentTokens(preset.color)['--color-on-primary'] }">
              <Icon v-if="store.accentColor === preset.color" icon="mdi:check" aria-hidden="true" />
            </span>
            <span>{{ preset.name }}</span>
          </button>
        </div>
        <div class="accent-custom">
          <AccentColorPicker :model-value="store.accentColor" @update:model-value="chooseAccent" />
          <button type="button" class="accent-reset" @click="chooseAccent(DEFAULT_ACCENT)">恢复默认</button>
        </div>
        <div class="accent-save-row">
          <button type="button" class="btn-primary" :disabled="accentSaving || !accentDirty" @click="saveAccent">{{ accentSaving ? '保存中…' : '保存' }}</button>
          <span>{{ accentDirty ? '有未保存的修改' : '已保存' }}</span>
        </div>
        <p v-if="accentSaveError" class="accent-feedback invalid" aria-live="polite">{{ accentSaveError }}</p>
      </div>
    </section>

    <!-- Account: own password change -->
    <section v-if="!session.isGuest.value" class="settings-section" v-show="activeCategory === 'account'">
      <h2 class="section-title">账户</h2>
      <div class="account-info-card">
        <div class="account-row">
          <span class="account-label">用户名</span>
          <span class="account-value">{{ session.currentUser.value?.username ?? '—' }}</span>
        </div>
        <div class="account-row">
          <span class="account-label">角色</span>
          <span class="account-value">
            <span class="user-role-badge" :class="`role-${session.currentUser.value?.role}`">
              {{ session.currentUser.value?.role === 'admin' ? '管理员' : '成员' }}
            </span>
          </span>
        </div>
      </div>
      <form class="change-pw-form" @submit.prevent="onChangeOwnPassword">
        <input v-model="ownPw.old" type="password" autocomplete="current-password" class="input" placeholder="当前密码" required />
        <input v-model="ownPw.new" type="password" autocomplete="new-password" minlength="8" class="input" placeholder="新密码 (≥8 位)" required />
        <input v-model="ownPw.confirm" type="password" autocomplete="new-password" minlength="8" class="input" placeholder="再次输入新密码" required />
        <button class="btn-sm btn-primary" type="submit" :disabled="changingOwnPw">
          {{ changingOwnPw ? '更新中…' : '修改密码' }}
        </button>
      </form>
      <p v-if="ownPwError" class="user-error">{{ ownPwError }}</p>
      <p v-if="ownPwSuccess" class="user-success">{{ ownPwSuccess }}</p>
      <PersonalMusicAccount
        v-if="!session.isGuest.value && personalPlatforms.length > 0"
        :platforms="personalPlatforms"
      />
    </section>

    <!-- Bot Management (create/edit/delete/start-stop) requires bot.manage -->
    <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'bots'">
      <h2 class="section-title">机器人管理</h2>
      <div class="bot-list">
        <div v-for="bot in store.bots" :key="bot.id">
          <div class="bot-item">
          <div class="bot-info">
            <div class="bot-name">{{ bot.name }}</div>
            <div class="bot-status" :class="botStatusClass(bot)">
              {{ botStatusText(bot) }}
            </div>
          </div>
          <div class="bot-actions">
            <button class="btn-sm" @click="toggleBot(bot.id, bot.connected)">
              {{ bot.connected ? '停止' : '启动' }}
            </button>
            <button class="btn-sm btn-edit" @click="openEditBot(bot)">
              <Icon icon="mdi:pencil" />
            </button>
            <button class="btn-sm btn-delete" @click="deleteBot(bot.id, bot.name)">
              <Icon icon="mdi:delete" />
            </button>
          </div>
          </div>
          <RoomControls :bot-id="bot.id" :name="bot.name" />
        </div>
      </div>

      <!-- Edit Bot Modal -->
      <div v-if="editingBot" class="edit-modal-overlay" @click.self="editingBot = null">
        <div class="edit-modal">
          <h3 class="modal-title">编辑机器人</h3>
          <div class="form-group">
            <label>名称</label>
            <input v-model="editForm.name" class="input" />
          </div>
          <div class="form-group">
            <label>服务器地址</label>
            <input v-model="editForm.serverAddress" class="input" placeholder="ts.example.com" />
          </div>
          <div class="form-row">
            <div class="form-group" style="flex:1">
              <label>端口</label>
              <input v-model.number="editForm.serverPort" type="number" class="input" />
            </div>
            <div class="form-group" style="flex:2">
              <label>昵称</label>
              <input v-model="editForm.nickname" class="input" />
            </div>
          </div>
          <div class="form-group">
            <label>默认频道名称（可选）</label>
            <input v-model="editForm.defaultChannel" :disabled="!!editForm.channelId" class="input" :class="{ disabled: !!editForm.channelId }" placeholder="音乐频道" />
          </div>
          <div class="form-group">
            <label>默认频道ID（可选）</label>
            <input v-model="editForm.channelId" :disabled="!!editForm.defaultChannel" class="input" :class="{ disabled: !!editForm.defaultChannel }" placeholder="如 12" />
          </div>
          <div class="form-group">
            <label>频道密码（可选）</label>
            <input v-model="editForm.channelPassword" class="input" type="password" />
          </div>
          <div class="form-group">
            <label>服务器密码（可选）</label>
            <input v-model="editForm.serverPassword" class="input" type="password" placeholder="服务器有密码时填写" />
          </div>
          <div class="form-group">
            <label>自定义头像</label>
            <CustomAvatarRow :bot-id="editingBot" />
          </div>
          <div class="modal-actions">
            <button class="btn-secondary" @click="editingBot = null">取消</button>
            <button class="btn-primary" @click="saveEditBot">保存（需重启机器人生效）</button>
          </div>
        </div>
      </div>

      <!-- Create Bot -->
      <div class="create-bot">
        <h3 class="subsection-title">创建新实例</h3>
        <div class="create-instance-layout">
          <aside class="create-instance-avatar">
            <div class="create-avatar-title">自定义头像 <span>可选</span></div>
            <AvatarUpload v-model="newBotAvatar" />
          </aside>
          <div class="create-instance-fields">
            <div class="create-field-section">
              <h4>基本信息</h4>
              <div class="create-field-grid">
                <div class="form-group">
                  <label for="new-bot-name">名称</label>
                  <input id="new-bot-name" v-model="newBotName" class="input" placeholder="我的音乐机器人" />
                </div>
                <div class="form-group">
                  <label for="new-bot-nickname">昵称</label>
                  <input id="new-bot-nickname" v-model="newBotNickname" class="input" placeholder="MusicBot" />
                </div>
              </div>
            </div>
            <div class="create-field-section">
              <h4>服务器连接</h4>
              <div class="create-field-grid create-server-grid">
                <div class="form-group">
                  <label for="new-bot-server">服务器地址</label>
                  <input id="new-bot-server" v-model="newBotServer" class="input" placeholder="localhost 或 ts.example.com" />
                </div>
                <div class="form-group">
                  <label for="new-bot-port">端口</label>
                  <input id="new-bot-port" v-model.number="newBotPort" type="number" class="input" placeholder="9987" />
                </div>
                <div class="form-group create-field-wide">
                  <label for="new-bot-password">服务器密码（可选）</label>
                  <input id="new-bot-password" v-model="newBotServerPassword" class="input" type="password" placeholder="服务器有密码时填写" />
                </div>
              </div>
            </div>
            <div class="create-field-section">
              <h4>默认频道</h4>
              <div class="create-field-grid">
                <div class="form-group">
                  <label for="new-bot-channel">频道名称（可选）</label>
                  <input id="new-bot-channel" v-model="newBotChannel" :disabled="!!newBotChannelId" class="input" :class="{ disabled: !!newBotChannelId }" placeholder="音乐频道" />
                </div>
                <div class="form-group">
                  <label for="new-bot-channel-id">频道 ID（可选）</label>
                  <input id="new-bot-channel-id" v-model="newBotChannelId" :disabled="!!newBotChannel" class="input" :class="{ disabled: !!newBotChannel }" placeholder="如 12" />
                </div>
              </div>
              <p class="create-field-hint">频道名称与 ID 任选其一填写。</p>
            </div>
            <div class="create-instance-actions"><button class="btn-primary" @click="createBot">创建</button></div>
          </div>
        </div>
      </div>
    </section>

    <!-- Jellyfin — optional self-hosted music source. Admin-configured
         connection (server URL + credentials), no QR flow. The card stays
         visible even while the source is disabled: the enable toggle below is
         the only UI that flips its enabledProviders membership, so hiding the
         card would leave no way to turn Jellyfin on. -->
    <section v-if="can('platform.auth')" class="settings-section" v-show="activeCategory === 'music'">
      <h2 class="section-title">Jellyfin 音乐库（可选）</h2>

      <div class="account-card">
        <div class="account-header">
          <Icon icon="mdi:jellyfish" class="account-icon jellyfin-icon" />
          <div class="account-info">
            <div class="account-name">Jellyfin</div>
            <div class="account-status" :class="{ logged: jellyfinAuth.loggedIn }">
              {{ jellyfinAuth.loggedIn ? `已连接: ${jellyfinAuth.nickname}` : '未连接' }}
            </div>
          </div>
        </div>

        <!-- Enable (opt-in source: presence in enabledProviders) -->
        <label class="profile-toggle behavior-toggle spotify-toggle">
          <div class="profile-toggle-text">
            <div class="profile-toggle-label">启用 Jellyfin 音源</div>
            <div class="profile-toggle-hint">开启后 Jellyfin 出现在搜索、首页与聊天命令（!play -j）的音源列表中。默认关闭，点击下方「保存」后生效。</div>
          </div>
          <input v-model="jellyfinEnabledForm" type="checkbox" class="profile-toggle-switch" />
        </label>

        <div class="form-group">
          <label>服务器地址</label>
          <input v-model="jellyfinForm.serverUrl" class="input" autocomplete="off" placeholder="https://jellyfin.example.com" />
        </div>

        <div class="setting-row spotify-row">
          <div class="setting-label">认证方式</div>
          <div class="spotify-btn-group">
            <button
              class="spotify-choice"
              :class="{ active: jellyfinForm.authMode === 'userpass' }"
              @click="jellyfinForm.authMode = 'userpass'"
            >账号密码</button>
            <button
              class="spotify-choice"
              :class="{ active: jellyfinForm.authMode === 'apikey' }"
              @click="jellyfinForm.authMode = 'apikey'"
            >API Key</button>
          </div>
        </div>

        <template v-if="jellyfinForm.authMode === 'userpass'">
          <div class="form-group">
            <label>用户名</label>
            <input v-model="jellyfinForm.username" class="input" autocomplete="off" placeholder="Jellyfin 用户名" />
          </div>
          <div class="form-group">
            <label>
              密码
              <span class="spotify-secret-hint" :class="{ set: jellyfinHasPassword }">
                {{ jellyfinHasPassword ? '已设置' : '未设置' }}
              </span>
            </label>
            <input
              v-model="jellyfinForm.password"
              class="input"
              type="password"
              autocomplete="off"
              placeholder="留空表示不修改已保存的密码"
            />
          </div>
        </template>
        <template v-else>
          <div class="form-group">
            <label>
              API Key
              <span class="spotify-secret-hint" :class="{ set: jellyfinHasApiKey }">
                {{ jellyfinHasApiKey ? '已设置' : '未设置' }}
              </span>
            </label>
            <input
              v-model="jellyfinForm.apiKey"
              class="input"
              type="password"
              autocomplete="off"
              placeholder="留空表示不修改已保存的 API Key"
            />
          </div>
          <div class="form-group">
            <label>用户 ID</label>
            <input v-model="jellyfinForm.userId" class="input" autocomplete="off" placeholder="该 Key 对应使用的 Jellyfin 用户 ID" />
          </div>
        </template>

        <div class="spotify-actions">
          <button class="btn-secondary" :disabled="jellyfinTesting" @click="testJellyfin">
            {{ jellyfinTesting ? '测试中…' : '测试连接' }}
          </button>
          <button class="btn-primary" :disabled="jellyfinSaving" @click="saveJellyfin">
            {{ jellyfinSaving ? '保存中…' : '保存' }}
          </button>
        </div>

        <p v-if="jellyfinMessage" class="spotify-message" :class="`tone-${jellyfinMessageTone}`">{{ jellyfinMessage }}</p>
      </div>
    </section>

    <section v-if="can('platform.auth') || can('bot.manage')" class="settings-section" v-show="activeCategory === 'music'">
      <h2 class="section-title">Subsonic 音乐库（可选）</h2>
      <div class="account-card">
        <p v-if="!can('bot.manage')" class="profile-section-hint">
          测试连接和修改 Subsonic 设置需要「机器人管理」权限。
        </p>
        <p v-else-if="!subsonicLoaded" class="profile-section-hint">
          {{ subsonicLoadFailed ? 'Subsonic 设置加载失败，请刷新页面重试。' : '正在加载 Subsonic 设置…' }}
        </p>
        <fieldset class="subsonic-fields" :disabled="!can('bot.manage') || !subsonicLoaded || subsonicBusy !== null">
          <label class="profile-toggle behavior-toggle spotify-toggle">
            <div class="profile-toggle-text">
              <div class="profile-toggle-label">启用 Subsonic 音源</div>
              <div class="profile-toggle-hint">开启后 Subsonic 出现在搜索、首页与聊天命令（!play -u）的音源列表中。默认关闭，点击下方「保存」后生效。</div>
            </div>
            <input v-model="subsonicForm.enabled" type="checkbox" class="profile-toggle-switch" />
          </label>
          <div class="form-group">
            <label for="subsonic-server">服务器地址</label>
            <input id="subsonic-server" v-model="subsonicForm.serverUrl" class="input" type="url" autocomplete="off" placeholder="https://music.example.com" />
          </div>
          <div class="form-group">
            <label for="subsonic-username">用户名</label>
            <input id="subsonic-username" v-model="subsonicForm.username" class="input" autocomplete="off" />
          </div>
          <div class="form-group">
            <label for="subsonic-password">密码</label>
            <input
              id="subsonic-password"
              v-model="subsonicForm.password"
              class="input"
              type="password"
              autocomplete="new-password"
              :placeholder="subsonicHasPassword ? '地址和用户名不变时可留空' : '服务器账户密码'"
            />
          </div>
          <div class="spotify-actions">
            <button class="btn-secondary" type="button" @click="submitSubsonic('test')">
              {{ subsonicBusy === 'test' ? '测试中…' : '测试连接' }}
            </button>
            <button class="btn-primary" type="button" @click="submitSubsonic('save')">
              {{ subsonicBusy === 'save' ? '保存中…' : '保存' }}
            </button>
          </div>
        </fieldset>
        <p v-if="subsonicMessage" class="spotify-message" :class="`tone-${subsonicMessage.tone}`" role="status">{{ subsonicMessage.text }}</p>
      </div>
    </section>

    <!-- Music Account - QR Code Login (platform auth) requires platform.auth.
         Cards for sources disabled via enabledProviders are hidden. -->
    <section v-if="can('platform.auth') && (providerOn('netease') || providerOn('qq') || providerOn('bilibili') || providerOn('kugou'))" class="settings-section" v-show="activeCategory === 'music'">
      <h2 class="section-title">音乐账号</h2>

      <!-- NetEase -->
      <div v-if="providerOn('netease')" class="account-card">
        <div class="account-header">
          <Icon icon="mdi:cloud-outline" class="account-icon" />
          <div class="account-info">
            <div class="account-name">网易云音乐</div>
            <div class="account-status" :class="{ logged: neteaseAuth.loggedIn }">
              {{ neteaseAuth.loggedIn ? `已登录: ${neteaseAuth.nickname}` : '未登录' }}
            </div>
          </div>
        </div>

        <div class="login-methods">
          <button
            class="login-btn"
            :class="{ active: neteaseLoginMode === 'qr' }"
            @click="startQrLogin('netease')"
            :disabled="neteaseQr.loading"
          >
            <Icon icon="mdi:qrcode" />
            扫码登录
          </button>
          <button
            class="login-btn"
            :class="{ active: neteaseLoginMode === 'cookie' }"
            @click="neteaseLoginMode = 'cookie'"
          >
            <Icon icon="mdi:cookie" />
            Cookie登录
          </button>
        </div>

        <!-- QR Code -->
        <div v-if="neteaseLoginMode === 'qr'" class="qr-section">
          <div v-if="neteaseQr.loading" class="qr-loading">
            <Icon icon="mdi:loading" class="spin" />
            生成二维码中...
          </div>
          <div v-else-if="neteaseQr.dataUrl" class="qr-wrap">
            <img :src="neteaseQr.dataUrl" class="qr-image" alt="QR Code" />
            <div class="qr-status" :class="neteaseQr.status">
              <template v-if="neteaseQr.status === 'waiting'">
                <Icon icon="mdi:cellphone" /> 请使用网易云音乐APP扫码
              </template>
              <template v-else-if="neteaseQr.status === 'scanned'">
                <Icon icon="mdi:check" /> 已扫码，请在手机上确认
              </template>
              <template v-else-if="neteaseQr.status === 'confirmed'">
                <Icon icon="mdi:check-circle" /> 登录成功!
              </template>
              <template v-else-if="neteaseQr.status === 'expired'">
                <Icon icon="mdi:refresh" /> 二维码已过期
                <button class="btn-link" @click="startQrLogin('netease')">重新生成</button>
              </template>
            </div>
          </div>
        </div>

        <!-- Cookie -->
        <div v-if="neteaseLoginMode === 'cookie'" class="cookie-section">
          <textarea
            v-model="neteaseCookie"
            class="textarea"
            placeholder="粘贴网易云音乐Cookie..."
            rows="3"
          />
          <button class="btn-primary btn-save" @click="saveCookie('netease')">保存Cookie</button>
        </div>
      </div>

      <!-- QQ Music -->
      <div v-if="providerOn('qq')" class="account-card">
        <div class="account-header">
          <Icon icon="mdi:music-circle-outline" class="account-icon" />
          <div class="account-info">
            <div class="account-name">QQ音乐</div>
            <div class="account-status" :class="{ logged: qqAuth.loggedIn }">
              {{ qqAuth.loggedIn ? `已登录: ${qqAuth.nickname}` : '未登录' }}
            </div>
            <div v-if="qqRenewalMessage" class="account-status">
              {{ qqRenewalMessage }}
            </div>
            <div v-if="qqAuth.renewalStatus" class="account-status">
              上次成功续期 {{ qqAuth.lastRefreshAt ? new Date(qqAuth.lastRefreshAt).toLocaleString() : '暂无记录' }}
            </div>
          </div>
        </div>

        <div class="login-methods">
          <button
            class="login-btn"
            :class="{ active: qqLoginMode === 'qr' }"
            @click="startQrLogin('qq')"
            :disabled="qqQr.loading"
          >
            <Icon icon="mdi:qrcode" />
            扫码登录
          </button>
          <button
            class="login-btn"
            :class="{ active: qqLoginMode === 'cookie' }"
            @click="qqLoginMode = 'cookie'"
          >
            <Icon icon="mdi:cookie" />
            Cookie登录
          </button>
        </div>

        <!-- QR Code -->
        <div v-if="qqLoginMode === 'qr'" class="qr-section">
          <div v-if="qqQr.loading" class="qr-loading">
            <Icon icon="mdi:loading" class="spin" />
            生成二维码中...
          </div>
          <div v-else-if="qqQr.dataUrl" class="qr-wrap">
            <img :src="qqQr.dataUrl" class="qr-image" alt="QR Code" />
            <div class="qr-status" :class="qqQr.status">
              <template v-if="qqQr.status === 'waiting'">
                <Icon icon="mdi:cellphone" /> 请使用手机QQ扫码
              </template>
              <template v-else-if="qqQr.status === 'scanned'">
                <Icon icon="mdi:check" /> 已扫码，请在手机上确认
              </template>
              <template v-else-if="qqQr.status === 'confirmed'">
                <Icon icon="mdi:check-circle" /> 登录成功!
              </template>
              <template v-else-if="qqQr.status === 'expired'">
                <Icon icon="mdi:refresh" /> 二维码已过期
                <button class="btn-link" @click="startQrLogin('qq')">重新生成</button>
              </template>
            </div>
          </div>
        </div>

        <!-- Cookie -->
        <div v-if="qqLoginMode === 'cookie'" class="cookie-section">
          <textarea
            v-model="qqCookie"
            class="textarea"
            placeholder="粘贴QQ音乐Cookie..."
            rows="3"
          />
          <button class="btn-primary btn-save" @click="saveCookie('qq')">保存Cookie</button>
        </div>
      </div>
      <!-- BiliBili -->
      <div v-if="providerOn('bilibili')" class="account-card">
        <div class="account-header">
          <Icon icon="mdi:video-outline" class="account-icon bilibili-icon" />
          <div class="account-info">
            <div class="account-name">哔哩哔哩</div>
            <div class="account-status" :class="{ logged: bilibiliAuth.loggedIn }">
              {{ bilibiliAuth.loggedIn ? `已登录: ${bilibiliAuth.nickname}` : '未登录' }}
            </div>
          </div>
        </div>

        <div class="login-methods">
          <button
            class="login-btn"
            :class="{ active: bilibiliLoginMode === 'qr' }"
            @click="startQrLogin('bilibili')"
            :disabled="bilibiliQr.loading"
          >
            <Icon icon="mdi:qrcode" />
            扫码登录
          </button>
          <button
            class="login-btn"
            :class="{ active: bilibiliLoginMode === 'cookie' }"
            @click="bilibiliLoginMode = 'cookie'"
          >
            <Icon icon="mdi:cookie" />
            Cookie登录
          </button>
        </div>

        <!-- QR Code -->
        <div v-if="bilibiliLoginMode === 'qr'" class="qr-section">
          <div v-if="bilibiliQr.loading" class="qr-loading">
            <Icon icon="mdi:loading" class="spin" />
            生成二维码中...
          </div>
          <div v-else-if="bilibiliQr.dataUrl" class="qr-wrap">
            <img :src="bilibiliQr.dataUrl" class="qr-image" alt="QR Code" />
            <div class="qr-status" :class="bilibiliQr.status">
              <template v-if="bilibiliQr.status === 'waiting'">
                <Icon icon="mdi:cellphone" /> 请使用哔哩哔哩APP扫码
              </template>
              <template v-else-if="bilibiliQr.status === 'scanned'">
                <Icon icon="mdi:check" /> 已扫码，请在手机上确认
              </template>
              <template v-else-if="bilibiliQr.status === 'confirmed'">
                <Icon icon="mdi:check-circle" /> 登录成功!
              </template>
              <template v-else-if="bilibiliQr.status === 'expired'">
                <Icon icon="mdi:refresh" /> 二维码已过期
                <button class="btn-link" @click="startQrLogin('bilibili')">重新生成</button>
              </template>
            </div>
          </div>
        </div>

        <!-- Cookie -->
        <div v-if="bilibiliLoginMode === 'cookie'" class="cookie-section">
          <textarea
            v-model="bilibiliCookie"
            class="textarea"
            placeholder="粘贴哔哩哔哩Cookie..."
            rows="3"
          />
          <button class="btn-primary btn-save" @click="saveCookie('bilibili')">保存Cookie</button>
        </div>
      </div>

      <!-- Kugou -->
      <div v-if="providerOn('kugou')" class="account-card">
        <div class="account-header">
          <Icon icon="mdi:music-circle-outline" class="account-icon kugou-icon" />
          <div class="account-info">
            <div class="account-name">酷狗音乐</div>
            <div class="account-status" :class="{ logged: kugouAuth.loggedIn }">
              {{ kugouAuth.loggedIn ? `已登录: ${kugouAuth.nickname}` : '未登录' }}
            </div>
          </div>
        </div>

        <div class="login-methods">
          <button
            class="login-btn"
            :class="{ active: kugouLoginMode === 'qr' }"
            @click="startQrLogin('kugou')"
            :disabled="kugouQr.loading"
          >
            <Icon icon="mdi:qrcode" />
            扫码登录
          </button>
          <button
            class="login-btn"
            :class="{ active: kugouLoginMode === 'cookie' }"
            @click="kugouLoginMode = 'cookie'"
          >
            <Icon icon="mdi:cookie" />
            Cookie登录
          </button>
        </div>

        <!-- QR Code -->
        <div v-if="kugouLoginMode === 'qr'" class="qr-section">
          <div v-if="kugouQr.loading" class="qr-loading">
            <Icon icon="mdi:loading" class="spin" />
            生成二维码中...
          </div>
          <div v-else-if="kugouQr.dataUrl" class="qr-wrap">
            <img :src="kugouQr.dataUrl" class="qr-image" alt="QR Code" />
            <div class="qr-status" :class="kugouQr.status">
              <template v-if="kugouQr.status === 'waiting'">
                <Icon icon="mdi:cellphone" /> 请使用酷狗音乐APP扫码
              </template>
              <template v-else-if="kugouQr.status === 'scanned'">
                <Icon icon="mdi:check" /> 已扫码，请在手机上确认
              </template>
              <template v-else-if="kugouQr.status === 'confirmed'">
                <Icon icon="mdi:check-circle" /> 登录成功!
              </template>
              <template v-else-if="kugouQr.status === 'expired'">
                <Icon icon="mdi:refresh" /> 二维码已过期
                <button class="btn-link" @click="startQrLogin('kugou')">重新生成</button>
              </template>
            </div>
          </div>
        </div>

        <!-- Cookie -->
        <div v-if="kugouLoginMode === 'cookie'" class="cookie-section">
          <textarea
            v-model="kugouCookie"
            class="textarea"
            placeholder="粘贴酷狗Cookie (token=...; userid=...)..."
            rows="3"
          />
          <button class="btn-primary btn-save" @click="saveCookie('kugou')">保存Cookie</button>
        </div>
      </div>
    </section>

    <!-- Default music source (issue #126): the source used by chat commands
         (!play/!add …) and the WebUI when no platform flag is given. Saving is a
         global bot setting, so gate on bot.manage like the other behavior rows. -->
    <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'playback'">
      <h2 class="section-title">默认音源</h2>
      <p class="profile-section-hint">
        设置不带音源参数时（如聊天里的 <code>!play 歌名</code> 或网页搜索）默认使用的音源。
        例如把默认音源设为「哔哩哔哩」后，点播 B 站音乐就不用每次都加 <code>-b</code>。
        选择「自动」则按内置优先级挑选第一个已启用的音源（网易云 → QQ → 酷狗 → Jellyfin → Subsonic → 哔哩哔哩 → YouTube）。
      </p>
      <div class="setting-row">
        <div class="setting-label">
          <Icon icon="mdi:music-box-multiple-outline" class="setting-icon" />
          默认音源
        </div>
        <div class="prefix-input-wrap">
          <select v-model="defaultPlatformForm" class="input input-sm default-source-select">
            <option value="">自动（按优先级）</option>
            <option v-for="opt in defaultSourceOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
          <button class="btn-primary" :disabled="defaultSourceSaving" @click="saveDefaultSource">
            {{ defaultSourceSaving ? '保存中…' : '保存' }}
          </button>
        </div>
      </div>
      <p v-if="defaultSourceMessage" class="spotify-message" :class="`tone-${defaultSourceMessageTone}`">{{ defaultSourceMessage }}</p>
    </section>

    <!-- Spotify (Connect) playback via librespot — requires platform.auth -->
    <section v-if="can('platform.auth')" class="settings-section" v-show="activeCategory === 'music'">
      <h2 class="section-title">Spotify 播放（实验性）</h2>
      <p class="spotify-disclaimer">{{ SPOTIFY_DISCLAIMER }}</p>

      <div class="account-card">
        <div class="account-header">
          <Icon icon="mdi:spotify" class="account-icon spotify-icon" />
          <div class="account-info">
            <div class="account-name">Spotify (librespot)</div>
            <div class="account-status" :class="`tone-${spotifyStatusSummary.tone}`">
              {{ spotifyStatusSummary.label }}
            </div>
          </div>
        </div>

        <!-- Enable -->
        <label class="profile-toggle behavior-toggle spotify-toggle">
          <div class="profile-toggle-text">
            <div class="profile-toggle-label">启用 Spotify 播放</div>
            <div class="profile-toggle-hint">开启后可通过 librespot 后端播放 Spotify（需 Premium 账号 + 你自己注册的开发者应用凭据）。默认关闭。</div>
          </div>
          <input v-model="spotifyForm.enabled" type="checkbox" class="profile-toggle-switch" />
        </label>

        <!-- Backend -->
        <div class="setting-row spotify-row">
          <div class="setting-label">播放后端</div>
          <div class="spotify-btn-group">
            <button
              v-for="b in SPOTIFY_BACKENDS"
              :key="b.value"
              class="spotify-choice"
              :class="{ active: spotifyForm.backend === b.value }"
              @click="spotifyForm.backend = b.value"
            >
              {{ b.label }}
            </button>
          </div>
        </div>

        <!-- Bitrate -->
        <div class="setting-row spotify-row">
          <div class="setting-label">比特率 (kbps)</div>
          <div class="spotify-btn-group">
            <button
              v-for="rate in SPOTIFY_BITRATES"
              :key="rate"
              class="spotify-choice"
              :class="{ active: spotifyForm.bitrate === rate }"
              @click="spotifyForm.bitrate = rate"
            >
              {{ rate }}
            </button>
          </div>
        </div>

        <!-- Client ID -->
        <div class="form-group">
          <label>Client ID</label>
          <input v-model="spotifyForm.clientId" class="input" autocomplete="off" placeholder="Spotify 开发者应用 Client ID" />
        </div>

        <!-- Client Secret (write-only) -->
        <div class="form-group">
          <label>
            Client Secret
            <span class="spotify-secret-hint" :class="{ set: spotifyHasSecret }">
              {{ spotifyHasSecret ? '已设置' : '未设置' }}
            </span>
          </label>
          <input
            v-model="spotifyForm.clientSecret"
            class="input"
            type="password"
            autocomplete="off"
            placeholder="留空表示不修改已保存的 Secret"
          />
        </div>

        <!-- Device name -->
        <div class="form-group">
          <label>设备名称</label>
          <input v-model="spotifyForm.deviceName" class="input" autocomplete="off" placeholder="TSMusicBot" />
        </div>

        <div class="spotify-actions">
          <button class="btn-primary" :disabled="spotifySaving" @click="saveSpotify">
            {{ spotifySaving ? '保存中…' : '保存' }}
          </button>
          <button class="btn-secondary spotify-connect" :disabled="spotifyConnecting" @click="connectSpotify">
            <Icon icon="mdi:spotify" />
            {{ spotifyConnecting ? '跳转中…' : '连接 Spotify' }}
          </button>
        </div>

        <p v-if="spotifyMessage" class="spotify-message" :class="`tone-${spotifyMessageTone}`">{{ spotifyMessage }}</p>
      </div>
    </section>

    <!-- Audio Quality requires quality -->
    <section v-if="can('quality')" class="settings-section" v-show="activeCategory === 'playback'">
      <h2 class="section-title">音质设置</h2>
      <div v-if="providerOn('jellyfin')" class="setting-row">
        <div class="setting-label">
          <Icon icon="mdi:jellyfish" class="setting-icon" />
          Jellyfin 音质
        </div>
        <div class="quality-options">
          <button
            v-for="q in jellyfinQualityLevels"
            :key="q.value"
            class="quality-btn"
            :class="{ active: jellyfinQuality === q.value }"
            @click="setJellyfinQuality(q.value)"
          >
            <div class="quality-name">{{ q.label }}</div>
            <div class="quality-desc">{{ q.desc }}</div>
          </button>
        </div>
      </div>
      <div v-if="enabledProviders.includes('subsonic')" class="setting-row">
        <div class="setting-label">Subsonic 音质</div>
        <div class="quality-options">
          <button
            v-for="q in subsonicQualityLevels"
            :key="q.value"
            class="quality-btn"
            :class="{ active: subsonicQuality === q.value }"
            :disabled="qualitySaving"
            @click="setQuality(q.value, 'subsonic')"
          >
            <div class="quality-name">{{ q.label }}</div>
            <div class="quality-desc">{{ q.desc }}</div>
          </button>
        </div>
      </div>
      <div v-if="sharedQualitySources.some(providerOn)" class="setting-row">
        <div class="setting-label">
          <Icon icon="mdi:music-note-eighth" class="setting-icon" />
          音源质量
        </div>
        <div class="quality-options">
          <button
            v-for="q in qualityLevels"
            :key="q.value"
            class="quality-btn"
            :class="{ active: neteaseQuality === q.value }"
            :disabled="qualitySaving"
            @click="setQuality(q.value)"
          >
            <div class="quality-name">{{ q.label }}</div>
            <div class="quality-desc">{{ q.desc }}</div>
          </button>
        </div>
      </div>
    </section>

    <!-- Command Prefix -->
    <section v-if="!session.isGuest.value" class="settings-section" v-show="activeCategory === 'commands'">
      <h2 class="section-title">命令设置</h2>
      <div class="setting-row">
        <div class="setting-label">
          <Icon icon="mdi:console" class="setting-icon" />
          命令前缀
        </div>
        <div class="prefix-input-wrap">
          <input v-model="commandPrefix" class="input input-sm" placeholder="!" />
          <button class="btn-primary" @click="savePrefix">保存</button>
        </div>
      </div>
    </section>

    <!-- Idle Timeout -->
    <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'playback'">
      <h2 class="section-title">行为设置</h2>
      <div class="setting-row">
        <div class="setting-label">
          <Icon icon="mdi:timer-off-outline" class="setting-icon" />
          <div>
            <div>闲置自动退出</div>
            <div style="font-size:12px; opacity:0.6; margin-top:2px">服务器上没有其他人时，机器人自动断开的等待时间（0 = 不退出）</div>
          </div>
        </div>
        <div class="prefix-input-wrap">
          <input
            v-model.number="idleTimeout"
            type="number"
            min="0"
            class="input input-sm"
            style="max-width:80px"
            placeholder="0"
          />
          <span style="font-size:13px; opacity:0.7">分钟</span>
          <button class="btn-primary" @click="saveIdleTimeout">保存</button>
        </div>
      </div>
      <label class="profile-toggle behavior-toggle">
        <div class="profile-toggle-text">
          <div class="profile-toggle-label">无人时自动暂停播放</div>
          <div class="profile-toggle-hint">服务器上只剩机器人自己时自动暂停，有人连接后自动继续播放（受协议限制，占用判断以整个服务器为准，无法精确到单个频道）</div>
        </div>
        <input
          v-model="autoPauseOnEmpty"
          type="checkbox"
          class="profile-toggle-switch"
          @change="saveAutoPause"
        />
      </label>

      <label class="profile-toggle behavior-toggle">
        <div class="profile-toggle-text">
          <div class="profile-toggle-label">语音闪避</div>
          <div class="profile-toggle-hint">检测到其他客户端说话时自动压低音乐音量，说话结束后恢复。默认关闭。</div>
        </div>
        <input
          v-model="voiceDuckingEnabled"
          type="checkbox"
          class="profile-toggle-switch"
          :disabled="voiceDuckingControlsDisabled"
          @change="saveVoiceDucking"
        />
      </label>

      <div class="setting-row voice-ducking-volume">
        <div class="setting-label">
          <Icon icon="mdi:volume-minus" class="setting-icon" />
          <div>
            <div>说话时保留原音量</div>
            <div class="voice-ducking-hint">例如设为 30%，有人说话时音乐将降至原音量的 30%。</div>
          </div>
        </div>
        <div class="voice-ducking-controls">
          <input
            v-model.number="voiceDuckingVolumePercent"
            type="range"
            min="0"
            max="100"
            step="0.1"
            class="voice-ducking-range"
            :disabled="voiceDuckingControlsDisabled"
            aria-label="说话时保留原音量百分比"
          />
          <div class="prefix-input-wrap">
            <input
              v-model.number="voiceDuckingVolumePercent"
              type="number"
              min="0"
              max="100"
              step="0.1"
              class="input input-sm"
              style="max-width:80px"
              :disabled="voiceDuckingControlsDisabled"
              aria-label="说话时保留原音量百分比"
              @blur="normalizeVoiceDuckingVolume"
            />
            <span class="voice-ducking-unit">%</span>
            <button class="btn-primary" :disabled="voiceDuckingControlsDisabled" @click="saveVoiceDucking">
              {{ !voiceDuckingLoaded ? '加载设置…' : voiceDuckingSaving ? '保存中…' : '保存比例' }}
            </button>
          </div>
        </div>
        <p
          v-if="voiceDuckingMessage"
          class="voice-ducking-message"
          :class="`tone-${voiceDuckingMessageTone}`"
          :role="voiceDuckingMessageTone === 'warn' ? 'alert' : 'status'"
          :aria-live="voiceDuckingMessageTone === 'warn' ? 'assertive' : 'polite'"
          aria-atomic="true"
        >
          {{ voiceDuckingMessage }}
        </p>
      </div>

      <label class="profile-toggle behavior-toggle">
        <div class="profile-toggle-text">
          <div class="profile-toggle-label">本地音频播放</div>
          <div class="profile-toggle-hint">关闭后会拒绝本地文件上传和本地歌曲播放。开启后，游客仍需单独获得「上传本地音频」权限。</div>
        </div>
        <input
          v-model="localAudioEnabled"
          type="checkbox"
          class="profile-toggle-switch"
          :disabled="savedLocalAudio === null || localAudioSaving"
          @change="saveLocalAudioEnabled"
        />
      </label>
      <p v-if="localAudioError" class="spotify-message tone-warn" role="alert">{{ localAudioError }}</p>

      <label class="profile-toggle behavior-toggle">
        <div class="profile-toggle-text">
          <div class="profile-toggle-label">保存/加载播放清单（含重启后自动恢复队列）</div>
          <div class="profile-toggle-hint">开启后可在网页与聊天命令（!save / !load / !queues）保存和加载播放清单，并在机器人重启后自动恢复并继续播放上次的队列。重启只能从当前曲目的开头恢复（不记忆进度）；Spotify 恢复为尽力而为。默认关闭。</div>
        </div>
        <input
          v-model="savedQueuesEnabled"
          type="checkbox"
          class="profile-toggle-switch"
          @change="saveSavedQueuesEnabled"
        />
      </label>

      <label class="profile-toggle behavior-toggle">
        <div class="profile-toggle-text">
          <div class="profile-toggle-label">直接播放单曲时不清空队列</div>
          <div class="profile-toggle-hint">开启后，直接播放单曲会插入到当前歌曲之后并立即播放，播完继续原队列，而不是清空整个队列。仅影响单曲的「直接播放」；歌单/专辑/电台仍会替换队列。默认关闭。</div>
        </div>
        <input
          v-model="playKeepsQueue"
          type="checkbox"
          class="profile-toggle-switch"
          @change="savePlayKeepsQueue"
        />
      </label>

      <!-- Admin-only: per-user music accounts. Off by default so an existing
           deployment keeps sharing one login with everyone. -->
      <label v-if="session.isAdmin.value" class="profile-toggle behavior-toggle">
        <div class="profile-toggle-text">
          <div class="profile-toggle-label">每个成员使用自己的音乐账号</div>
          <div class="profile-toggle-hint">开启后，成员可用自己绑定或管理员分配的账号访问网页搜索、歌单和推荐。仅网易云支持成员扫码绑定。没有专属账号时使用机器人共享账号。房间播歌始终使用共享账号。</div>
        </div>
        <input
          v-model="perUserMusicAccounts"
          type="checkbox"
          class="profile-toggle-switch"
          @change="savePerUserMusicAccounts"
        />
      </label>

      <!-- Admin-only: the pool of logins that can be handed to members. Only
           meaningful while the toggle above is on. -->
      <div v-if="session.isAdmin.value && perUserMusicAccounts" class="pool-wrap">
        <div class="pool-title">音乐账号分配</div>
        <div class="pool-hint">添加管理员拥有的账号，分配给指定成员（也可以分配给其他管理员）。成员自己绑定的账号优先；未绑定的人使用分配给自己的账号；都没有时回到机器人的共享账号。这些账号同样只作用于<strong>网页端</strong>，房间里的播放始终用共享账号。</div>
        <MusicAccountPool />
      </div>
    </section>

    <!-- Guest Mode (admin only) -->
    <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'access'">
      <h2 class="section-title">游客模式</h2>
      <p class="profile-section-hint">开启后，访客无需登录即可进入并点歌（默认关闭）。游客仅可调整个人外观，无法查看或修改管理设置。下面逐项决定游客可用的能力。</p>

      <label class="profile-toggle behavior-toggle">
        <div class="profile-toggle-text">
          <div class="profile-toggle-label">允许游客访问</div>
          <div class="profile-toggle-hint">保存后生效。开启后登录页会出现「以游客身份进入」，关闭后所有游客会话立即失效。</div>
        </div>
        <input v-model="guestMode.enabled" type="checkbox" class="profile-toggle-switch" :disabled="guestControlsDisabled" />
      </label>

      <div v-if="guestMode.enabled" class="perm-group">
        <div class="perm-group-title">游客权限</div>
        <p class="profile-section-hint">「上传本地音频」也允许上传视频提取音轨。加入队列和播放需分别授权。</p>
        <div class="perm-checks">
          <label v-for="f in GUEST_FLAGS" :key="f.token" class="perm-check">
            <input type="checkbox" v-model="guestMode.permissions[f.token]" :disabled="guestControlsDisabled" />
            {{ f.label }}
          </label>
        </div>
      </div>

      <div v-if="guestMode.enabled" class="perm-group">
        <div class="perm-group-title">可控制的机器人</div>
        <label class="perm-check">
          <input type="checkbox" v-model="guestMode.botsAll" :disabled="guestControlsDisabled" />
          全部机器人
        </label>
        <div v-if="!guestMode.botsAll" class="perm-checks perm-bots">
          <label v-for="bot in store.bots" :key="bot.id" class="perm-check">
            <input
              type="checkbox"
              :checked="guestMode.selectedBotIds.includes(bot.id)"
              :disabled="guestControlsDisabled"
              @change="toggleGuestBot(bot.id, ($event.target as HTMLInputElement).checked)"
            />
            {{ bot.name }}
          </label>
          <span v-if="store.bots.length === 0" class="user-empty">还没有机器人。</span>
        </div>
      </div>

      <div class="form-actions">
        <button class="btn-primary" :disabled="guestControlsDisabled" @click="saveGuestMode">
          {{ guestSaving ? '保存中…' : '保存' }}
        </button>
      </div>
      <p
        v-if="guestMessage"
        class="spotify-message"
        :class="`tone-${guestMessage.tone}`"
        :role="guestMessage.tone === 'warn' ? 'alert' : 'status'"
      >{{ guestMessage.text }}</p>
      <p v-else-if="!guestLoaded" class="spotify-message" role="status">正在加载游客设置…</p>
    </section>

    <!-- Command Permissions (admin only) -->
    <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'commands'">
      <h2 class="section-title">命令权限</h2>
      <p class="profile-section-hint">
        限制谁能在 TeamSpeak 聊天里运行管理类命令（stop / clear / remove / move / vol / mode）。
        填写允许的服务器组 ID（逗号分隔）。留空 = 不限制，所有人可用。如何查看服务器组 ID 见 README。
      </p>
      <div class="setting-row">
        <div class="prefix-input-wrap">
          <input v-model="adminGroupsText" class="input input-sm" placeholder="如 6, 8" />
          <button class="btn-primary" :disabled="adminGroupsSaving" @click="saveAdminGroups">
            {{ adminGroupsSaving ? '保存中…' : '保存' }}
          </button>
        </div>
      </div>
    </section>

    <!-- Public WebUI / OpenProtocol Panel URL (admin only) -->
    <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'bots'">
      <h2 class="section-title section-title-help">
        公开访问地址
        <span
          class="help-tip"
          :class="{ open: publicUrlHelpOpen }"
          @keydown.escape="publicUrlHelpOpen = false"
          @focusout="onPublicUrlHelpFocusOut"
        >
          <button
            type="button"
            class="help-tip-btn"
            aria-label="公开访问地址说明"
            aria-controls="public-url-help"
            :aria-expanded="publicUrlHelpOpen"
            @click="publicUrlHelpOpen = !publicUrlHelpOpen"
          >
            <Icon icon="mdi:help-circle-outline" />
          </button>
          <span id="public-url-help" class="help-popover" role="region" aria-label="公开访问地址说明">
            生成机器人专属链接，并通过
            <a
              href="https://github.com/Dr1mH4X/tsclient-rs/blob/master/docs/open-protocol.md"
              target="_blank"
              rel="noopener noreferrer"
            >OpenProtocol</a>
            向支持的 TeamSpeak 客户端提供面板入口。留空时，专属链接使用当前浏览器地址，客户端不显示面板入口。
          </span>
        </span>
      </h2>
      <div class="prefix-input-wrap public-url-row">
        <input
          id="public-url-input"
          v-model="publicUrlForm"
          type="url"
          autocomplete="off"
          aria-label="公开访问地址"
          class="input"
          :disabled="!publicUrlLoaded || publicUrlSaving"
          placeholder="https://music.example.com"
        />
        <button
          type="button"
          class="btn-secondary"
          :disabled="!publicUrlLoaded || publicUrlSaving"
          @click="fillCurrentOrigin"
        >使用当前地址</button>
        <button
          type="button"
          class="btn-primary"
          :disabled="!publicUrlLoaded || publicUrlSaving"
          @click="savePublicUrl"
        >{{ publicUrlSaving ? '保存中…' : '保存' }}</button>
      </div>
      <p
        v-if="publicUrlMessage"
        class="spotify-message"
        :class="`tone-${publicUrlMessage.tone}`"
        role="status"
      >{{ publicUrlMessage.text }}</p>
    </section>

    <!-- Bot Profile (TeamSpeak Behavior) -->
    <section v-if="can('bot.manage')" class="settings-section" v-show="activeCategory === 'bots'">
      <h2 class="section-title">机器人 Profile（TeamSpeak 行为）</h2>
      <p class="profile-section-hint">控制 bot 在 TeamSpeak 上自动同步歌曲信息的方式。⚠️ 标记的项会触发频道里所有人的提示音。</p>
      <div v-if="store.bots.length === 0" class="empty-hint">还没有机器人，先在上面创建一个。</div>
      <div v-else class="profile-bot-list">
        <div v-for="bot in store.bots" :key="bot.id" class="profile-bot">
          <button
            class="profile-bot-header"
            :class="{ expanded: profileExpanded[bot.id] }"
            @click="toggleProfileExpanded(bot.id)"
          >
            <Icon :icon="profileExpanded[bot.id] ? 'mdi:chevron-down' : 'mdi:chevron-right'" />
            <span class="profile-bot-name">{{ bot.name }}</span>
          </button>
          <div v-if="profileExpanded[bot.id]" class="profile-toggles">
            <div v-if="profileLoadError[bot.id]" class="profile-loading profile-error">
              {{ profileLoadError[bot.id] }}
              <button class="btn-link" @click="loadProfileConfig(bot.id)">重试</button>
            </div>
            <div v-else-if="!profileConfigs[bot.id]" class="profile-loading">加载中...</div>
            <label
              v-else
              v-for="t in PROFILE_TOGGLES"
              :key="t.key"
              class="profile-toggle"
            >
              <div class="profile-toggle-text">
                <div class="profile-toggle-label">
                  {{ t.label }}
                  <span v-if="t.warning" class="profile-warn-tag">⚠️ {{ t.warning }}</span>
                </div>
                <div class="profile-toggle-hint">{{ t.hint }}</div>
              </div>
              <input
                type="checkbox"
                class="profile-toggle-switch"
                :checked="profileConfigs[bot.id][t.key]"
                @change="updateProfile(bot.id, t.key, ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <div v-if="profileConfigs[bot.id]" class="profile-toggle profile-toggle-static">
              <div class="profile-toggle-text">
                <div class="profile-toggle-label">自定义头像</div>
                <div class="profile-toggle-hint">无论封面同步是否开启，停播时都会回到这张图</div>
              </div>
              <CustomAvatarRow :bot-id="bot.id" />
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- User Management -->
    <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'access'">
      <h2 class="section-title">用户管理</h2>
      <div class="user-list">
        <div v-for="u in userList" :key="u.id" class="user-row-wrap">
          <div class="user-item">
            <div class="user-info">
              <div class="user-name">
                {{ u.username }}
                <span class="user-role-badge" :class="`role-${u.role}`">
                  {{ u.role === 'admin' ? '管理员' : '成员' }}
                </span>
                <span v-if="session.currentUser.value && u.id === session.currentUser.value.id" class="user-self-badge">本人</span>
              </div>
              <div class="user-created">创建于 {{ formatDate(u.createdAt) }}</div>
            </div>
            <div class="user-actions">
              <span v-if="u.role === 'admin'" class="perm-admin-label">全部权限（管理员）</span>
              <button
                v-else
                class="btn-sm"
                :class="{ 'btn-primary': permEditingId === u.id }"
                @click="onTogglePermEditor(u)"
              >
                <Icon icon="mdi:shield-key" /> 权限
              </button>
              <button
                v-if="u.role === 'member'"
                class="btn-sm"
                :class="{ 'btn-primary': djEditingId === u.id }"
                :aria-expanded="djEditingId === u.id"
                @click="djEditingId = djEditingId === u.id ? null : u.id"
              >
                <Icon icon="mdi:timer-outline" /> 临时 DJ
              </button>
              <button class="btn-sm" @click="openResetPassword(u)">
                <Icon icon="mdi:lock-reset" /> 重置密码
              </button>
              <button
                class="btn-sm"
                :disabled="changingRoleId === u.id || isLastAdmin(u)"
                :title="isLastAdmin(u) ? '不能降级唯一的管理员' : (u.role === 'admin' ? '降级为成员' : '提升为管理员')"
                @click="onToggleRole(u)"
              >
                <Icon icon="mdi:account-cog" />
                {{ u.role === 'admin' ? '降为成员' : '提升管理员' }}
              </button>
              <button
                class="btn-sm btn-delete"
                :disabled="!!(session.currentUser.value && u.id === session.currentUser.value.id) || isLastAdmin(u)"
                :title="session.currentUser.value && u.id === session.currentUser.value.id ? '不能删除自己' : (isLastAdmin(u) ? '不能删除唯一的管理员' : '')"
                @click="onDeleteUser(u)"
              >
                <Icon icon="mdi:delete" />
              </button>
            </div>
          </div>

          <TemporaryDjEditor
            v-if="u.role === 'member' && djEditingId === u.id"
            :key="u.id"
            :member-id="u.id"
            :bots="store.bots"
          />

          <!-- Inline permission editor (members only) -->
          <div v-if="permEditingId === u.id" class="perm-editor">
            <div v-if="permLoading" class="user-empty">加载权限中…</div>
            <template v-else>
              <div class="perm-group">
                <div class="perm-group-title">能力</div>
                <div class="perm-checks">
                  <label v-for="cap in CAPABILITIES" :key="cap.token" class="perm-check">
                    <input
                      type="checkbox"
                      :checked="permDraft.capabilities.includes(cap.token)"
                      @change="toggleCapability(cap.token, ($event.target as HTMLInputElement).checked)"
                    />
                    {{ cap.label }}
                  </label>
                </div>
              </div>

              <div class="perm-group">
                <div class="perm-group-title">机器人</div>
                <label class="perm-check">
                  <input type="checkbox" v-model="permDraft.botsAll" />
                  全部机器人
                </label>
                <div v-if="!permDraft.botsAll" class="perm-checks perm-bots">
                  <label v-for="bot in store.bots" :key="bot.id" class="perm-check">
                    <input
                      type="checkbox"
                      :checked="permDraft.selectedBotIds.includes(bot.id)"
                      @change="toggleBotSelection(bot.id, ($event.target as HTMLInputElement).checked)"
                    />
                    {{ bot.name }}
                  </label>
                  <span v-if="store.bots.length === 0" class="user-empty">还没有机器人。</span>
                </div>
              </div>

              <p v-if="permError" class="user-error">{{ permError }}</p>
              <div class="form-actions">
                <button class="btn-sm" @click="permEditingId = null">取消</button>
                <button class="btn-sm btn-primary" :disabled="permSaving" @click="onSavePermissions(u)">
                  {{ permSaving ? '保存中…' : '保存' }}
                </button>
              </div>
            </template>
          </div>
        </div>
        <div v-if="userList.length === 0 && !userLoadError" class="user-empty">加载中…</div>
        <div v-if="userLoadError" class="user-error">{{ userLoadError }}</div>
      </div>

      <form class="user-add-form" @submit.prevent="onCreateUser">
        <input v-model="newUser.username" class="input" placeholder="新用户名 (3-32 字符)" required />
        <input v-model="newUser.password" type="password" class="input" placeholder="密码 (≥8 位)" minlength="8" required />
        <select v-model="newUser.role" class="input user-role-select">
          <option value="member">成员</option>
          <option value="admin">管理员</option>
        </select>
        <button class="btn-sm btn-primary" type="submit" :disabled="creatingUser">
          {{ creatingUser ? '创建中…' : '添加用户' }}
        </button>
      </form>
      <p v-if="userMutationError" class="user-error">{{ userMutationError }}</p>

      <!-- Reset password modal -->
      <div v-if="resetTarget" class="edit-modal-overlay" @click.self="resetTarget = null">
        <div class="edit-modal">
          <h3 class="modal-title">重置 {{ resetTarget.username }} 的密码</h3>
          <p class="modal-hint">该用户的所有会话将被强制下线。</p>
          <div class="form-group">
            <label>新密码 (≥8 位)</label>
            <input v-model="resetPassword" type="password" class="input" minlength="8" />
          </div>
          <p v-if="resetError" class="user-error">{{ resetError }}</p>
          <div class="form-actions">
            <button class="btn-sm" @click="resetTarget = null">取消</button>
            <button class="btn-sm btn-primary" :disabled="resettingPw" @click="onConfirmReset">
              {{ resettingPw ? '保存中…' : '确认重置' }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- API Keys -->
    <section v-if="!session.isGuest.value" class="settings-section" v-show="activeCategory === 'account'">
      <h2 class="section-title">API 密钥</h2>
      <p class="apikey-hint">
        通过 API Key 调用本机的 REST API（请求头 <code>Authorization: Bearer</code> 或 <code>X-API-Key</code>）。
        权限与你的账户一致；明文只在生成时显示一次，之后仅能看到前缀。
      </p>
      <div class="user-list">
        <div v-for="k in apiKeyList" :key="k.id" class="user-item">
          <div class="user-info">
            <div class="user-name">{{ k.name }}</div>
            <div class="apikey-meta">
              <code class="apikey-prefix">{{ k.keyPrefix }}…</code>
              <span>创建于 {{ formatDate(k.createdAt) }}</span>
              <span>{{ k.lastUsedAt ? `最后使用 ${formatDate(k.lastUsedAt)}` : '从未使用' }}</span>
            </div>
          </div>
          <div class="user-actions">
            <button class="btn-sm btn-delete" title="吊销此密钥" @click="onRevokeApiKey(k)">
              <Icon icon="mdi:delete" />
            </button>
          </div>
        </div>
        <div v-if="apiKeyList.length === 0 && !apiKeyLoadError" class="user-empty">还没有 API Key。</div>
        <div v-if="apiKeyLoadError" class="user-error">{{ apiKeyLoadError }}</div>
      </div>

      <form class="user-add-form" @submit.prevent="onCreateApiKey">
        <input v-model="newApiKeyName" class="input" placeholder="密钥名称（如：home-assistant）" maxlength="64" required />
        <button class="btn-sm btn-primary" type="submit" :disabled="creatingApiKey">
          {{ creatingApiKey ? '生成中…' : '生成密钥' }}
        </button>
      </form>
      <p v-if="apiKeyMutationError" class="user-error">{{ apiKeyMutationError }}</p>

      <!-- Created key modal: plaintext shown exactly once -->
      <div v-if="createdKey" class="edit-modal-overlay" @click.self="createdKey = null">
        <div class="edit-modal">
          <h3 class="modal-title">密钥「{{ createdKey.key.name }}」已生成</h3>
          <p class="modal-hint">请立即复制保存——这串明文只显示这一次，关闭后只能看到前缀。</p>
          <div class="apikey-raw-row">
            <code class="apikey-raw">{{ createdKey.rawKey }}</code>
            <button class="btn-sm" @click="copyCreatedKey">
              <Icon icon="mdi:content-copy" /> 复制
            </button>
          </div>
          <p v-if="keyCopied" class="apikey-copied">已复制到剪贴板</p>
          <div class="form-actions">
            <button class="btn-sm btn-primary" @click="createdKey = null">完成</button>
          </div>
        </div>
      </div>
    </section>

    <!-- Audit Log -->
    <section v-if="session.isAdmin.value" class="settings-section" v-show="activeCategory === 'audit'">
      <h2 class="section-title">
        操作审计
        <button class="audit-refresh-btn" @click="loadAudit" :disabled="auditLoading" title="刷新">
          <Icon icon="mdi:refresh" :class="{ spinning: auditLoading }" />
        </button>
      </h2>
      <div v-if="auditLoadError" class="user-error">{{ auditLoadError }}</div>
      <div v-else-if="auditEntries.length === 0 && !auditLoading" class="user-empty">暂无操作记录</div>
      <div v-else class="audit-list">
        <div v-for="e in auditEntries" :key="e.id" class="audit-row">
          <div class="audit-time">{{ formatDateTime(e.timestamp) }}</div>
          <div class="audit-actor">{{ e.actorUsername ?? '—' }}</div>
          <div class="audit-action" :class="auditActionClass(e.action)">{{ describeAction(e) }}</div>
        </div>
      </div>
    </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import RoomControls from '../components/RoomControls.vue';
import { ref, reactive, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import AvatarUpload from '../components/AvatarUpload.vue';
import CustomAvatarRow from '../components/CustomAvatarRow.vue';
import AccentColorPicker from '../components/AccentColorPicker.vue';
import PersonalMusicAccount from '../components/PersonalMusicAccount.vue';
import MusicAccountPool from '../components/MusicAccountPool.vue';
import TemporaryDjEditor from '../components/TemporaryDjEditor.vue';
import QRCode from 'qrcode';
import { usePlayerStore } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import { ACCENT_PRESETS, DEFAULT_ACCENT, accentTokens, readGuestAccent } from '../styles/accent.js';
import {
  buildSpotifyPayload,
  parseSpotifyRedirect,
  statusSummary,
  SPOTIFY_DISCLAIMER,
  type SpotifyConfigForm,
  type SpotifyStatus,
} from '../composables/useSpotifySettings.js';

const store = usePlayerStore();
function chooseAccent(color: string) {
  store.setAccentColor(color);
  accentSaveError.value = '';
}

function botStatusClass(bot: any) {
  if (!bot.connected) return 'offline';
  if (bot.playing) return 'playing';
  if (bot.paused) return 'paused';
  return 'online';
}

function botStatusText(bot: any) {
  if (!bot.connected) return '离线';
  if (bot.playing) return '播放中';
  if (bot.paused) return '已暂停';
  return '在线';
}

const newBotName = ref('');
const newBotServer = ref('');
const newBotPort = ref(9987);
const newBotNickname = ref('MusicBot');
const newBotChannel = ref('');
const newBotChannelId = ref('');
const newBotServerPassword = ref('');
const newBotAvatar = ref<string | null>(null);

// Edit bot
const editingBot = ref<string | null>(null);
const editForm = reactive({
  name: '',
  serverAddress: '',
  serverPort: 9987,
  nickname: '',
  defaultChannel: '',
  channelId: '',
  channelPassword: '',
  serverPassword: '',
});

const neteaseCookie = ref('');
const qqCookie = ref('');
const bilibiliCookie = ref('');
const kugouCookie = ref('');
const commandPrefix = ref('!');

// Audio quality
const sharedQualitySources = ['netease', 'qq', 'kugou', 'bilibili'];
const neteaseQuality = ref('exhigh');
const subsonicQuality = ref('direct');
const qualitySaving = ref(false);
const qualityLevels = [
  { value: 'standard', label: '标准', desc: '128kbps MP3' },
  { value: 'higher', label: '较高', desc: '192kbps MP3' },
  { value: 'exhigh', label: '极高', desc: '320kbps MP3' },
  { value: 'lossless', label: '无损', desc: 'FLAC' },
  { value: 'hires', label: 'Hi-Res', desc: '高解析度' },
  { value: 'jymaster', label: '超清母带', desc: '最高质量' },
] as const;

const subsonicQualityLevels = [
  { value: 'direct', label: '默认', desc: '服务器默认' },
  ...qualityLevels.slice(0, 4),
  { value: 'hires', label: '原始流', desc: '不转码' },
];

// Jellyfin quality tiers (direct = untranscoded original; the rest are
// server-side transcodes for low-bandwidth Jellyfin links).
const jellyfinQuality = ref('direct');
const jellyfinQualityLevels = [
  { value: 'direct', label: '原始直传', desc: 'Direct（无转码）' },
  { value: '320', label: '320kbps', desc: '服务器转码' },
  { value: '192', label: '192kbps', desc: '服务器转码' },
  { value: '128', label: '128kbps', desc: '服务器转码' },
];

async function loadQuality() {
  try {
    const res = await axios.get('/api/music/quality');
    neteaseQuality.value = res.data.netease || 'exhigh';
    subsonicQuality.value = res.data.subsonic === 'jymaster' ? 'hires' : res.data.subsonic || 'direct';
    jellyfinQuality.value = res.data.jellyfin || 'direct';
  } catch { /* ignore */ }
}

async function setQuality(q: string, platform?: 'subsonic') {
  if (qualitySaving.value) return;
  qualitySaving.value = true;
  try {
    await axios.post('/api/music/quality', { quality: q, platform });
    if (platform === 'subsonic') subsonicQuality.value = q;
    else neteaseQuality.value = q;
  } catch {
    store.notify('保存音质设置失败', 'error');
  } finally {
    qualitySaving.value = false;
  }
}

async function setJellyfinQuality(q: string) {
  jellyfinQuality.value = q;
  try {
    await axios.post('/api/music/quality', { quality: q, platform: 'jellyfin' });
  } catch { /* ignore */ }
}

// Login mode: 'qr' | 'cookie' | null
const neteaseLoginMode = ref<'qr' | 'cookie' | null>(null);
const qqLoginMode = ref<'qr' | 'cookie' | null>(null);
const bilibiliLoginMode = ref<'qr' | 'cookie' | null>(null);
const kugouLoginMode = ref<'qr' | 'cookie' | null>(null);

// Auth status
const neteaseAuth = reactive({ loggedIn: false, nickname: '', avatarUrl: '' });
const qqAuth = reactive({
  loggedIn: false, nickname: '', avatarUrl: '',
  renewalStatus: '' as '' | 'cookie_only' | 'scheduled' | 'retrying' | 'reauth_required',
  nextRefreshAt: null as string | null,
  lastRefreshAt: null as string | null,
});
const qqRenewalMessage = computed(() => {
  const next = qqAuth.nextRefreshAt ? new Date(qqAuth.nextRefreshAt).toLocaleString() : '';
  switch (qqAuth.renewalStatus) {
    case 'cookie_only': return '没有续期凭据，请扫码授权';
    case 'reauth_required': return '续期已暂停，请重新扫码';
    case 'scheduled': return `下次自动续期 ${next}`;
    case 'retrying': return `续期将于 ${next} 重试`;
    default: return '';
  }
});
const bilibiliAuth = reactive({ loggedIn: false, nickname: '', avatarUrl: '' });
const kugouAuth = reactive({ loggedIn: false, nickname: '', avatarUrl: '' });
const jellyfinAuth = reactive({ loggedIn: false, nickname: '' });

// Server-side source gate (enabledProviders): cards for disabled sources are
// hidden. Empty until GET /api/bot/settings responds — treat as all-on so a
// slow load doesn't blank the page.
const enabledProviders = ref<string[]>([]);
function providerOn(p: string): boolean {
  return enabledProviders.value.length === 0 || enabledProviders.value.includes(p);
}

// Sources the member can hold a personal account for. Only enabled ones are
// offered — /api/me/music serves a fixed set regardless of config.
const PERSONAL_PLATFORMS = ['netease', 'qq', 'kugou', 'bilibili'] as const;
const personalPlatforms = computed(() => PERSONAL_PLATFORMS.filter((p) => providerOn(p)));

// --- Default music source (issue #126) ---
// Chinese labels for the gateable providers, shown in the default-source select.
const PROVIDER_LABELS: Record<string, string> = {
  netease: '网易云音乐',
  qq: 'QQ音乐',
  kugou: '酷狗音乐',
  bilibili: '哔哩哔哩',
  youtube: 'YouTube',
  jellyfin: 'Jellyfin',
  subsonic: 'Subsonic',
};
// Empty string = "auto" (follow the fixed priority order); persisted as null.
const defaultPlatformForm = ref('');
const defaultSourceSaving = ref(false);
const defaultSourceMessage = ref('');
const defaultSourceMessageTone = ref<'ok' | 'warn'>('ok');
// Only currently-enabled sources can be picked as the default.
const defaultSourceOptions = computed(() =>
  enabledProviders.value
    .filter((p) => p in PROVIDER_LABELS)
    .map((p) => ({ value: p, label: PROVIDER_LABELS[p] })),
);

async function saveDefaultSource() {
  defaultSourceSaving.value = true;
  defaultSourceMessage.value = '';
  try {
    const res = await axios.post('/api/bot/settings', {
      defaultPlatform: defaultPlatformForm.value || null,
    });
    defaultPlatformForm.value = res.data?.defaultPlatform ?? '';
    // Push the new default across the app immediately (search bar / play calls
    // read store.defaultSource, refreshed via GET /api/music/providers).
    await store.fetchProviders();
    defaultSourceMessageTone.value = 'ok';
    defaultSourceMessage.value = '已保存';
  } catch (err: any) {
    defaultSourceMessageTone.value = 'warn';
    defaultSourceMessage.value = err?.response?.status === 403
      ? '没有权限修改设置（需要 bot.manage）'
      : '保存失败，请稍后重试';
  } finally {
    defaultSourceSaving.value = false;
  }
}

// --- Jellyfin connection (admin-configured; password/apiKey are write-only) ---
const jellyfinForm = reactive({
  serverUrl: '',
  authMode: 'userpass' as 'userpass' | 'apikey',
  username: '',
  password: '',
  apiKey: '',
  userId: '',
});
const jellyfinHasPassword = ref(false);
const jellyfinHasApiKey = ref(false);
const jellyfinSaving = ref(false);
const jellyfinTesting = ref(false);
const jellyfinMessage = ref('');
const jellyfinMessageTone = ref<'ok' | 'warn'>('ok');
// Jellyfin is opt-in: its "enabled" bit is membership in enabledProviders
// (unlike Spotify's dedicated spotify.enabled flag). Only trust the toggle
// once the real list has loaded, so an early save can't clobber the other
// providers with the empty placeholder list.
const jellyfinEnabledForm = ref(false);
const enabledProvidersLoaded = ref(false);

const subsonicForm = reactive({ enabled: false, serverUrl: '', username: '', password: '' });
const subsonicLoaded = ref(false);
const subsonicLoadFailed = ref(false);
const subsonicHasPassword = ref(false);
const subsonicBusy = ref<'test' | 'save' | null>(null);
const subsonicMessage = ref<{ text: string; tone: 'ok' | 'warn' } | null>(null);

function applySubsonicConfig(config?: { serverUrl: string; username: string; hasPassword: boolean }, enabled = false) {
  if (!config) return;
  Object.assign(subsonicForm, {
    enabled, serverUrl: config.serverUrl, username: config.username, password: '',
  });
  subsonicHasPassword.value = config.hasPassword;
  subsonicLoaded.value = true;
  subsonicLoadFailed.value = false;
}

function refreshLibrarySources() {
  // Settings returns only gateable sources. Keep the two independent switches
  // and reflect a successful save even if the next /providers request fails.
  const separate = store.enabledProviders.filter(p => p === 'local' || p === 'spotify');
  store.setProviders([...enabledProviders.value, ...separate], defaultPlatformForm.value);
  store.lastFetchTime = 0;
  return store.fetchProviders();
}

async function submitSubsonic(action: 'test' | 'save') {
  subsonicBusy.value = action;
  subsonicMessage.value = null;
  const { enabled, ...connection } = subsonicForm;
  try {
    if (action === 'test') {
      const { data } = await axios.post('/api/auth/subsonic/test', connection);
      subsonicMessage.value = data.ok
        ? { tone: 'ok', text: ['连接成功', data.serverName, data.version].filter(Boolean).join(' · ') }
        : { tone: 'warn', text: data.error ?? '连接失败' };
      return;
    }
    const payload: Record<string, unknown> = { subsonic: connection };
    if (enabledProvidersLoaded.value) {
      const others = enabledProviders.value.filter((p) => p !== 'subsonic');
      payload.enabledProviders = enabled ? [...others, 'subsonic'] : others;
    }
    const { data } = await axios.post('/api/bot/settings', payload);
    enabledProviders.value = data.enabledProviders;
    enabledProvidersLoaded.value = true;
    applySubsonicConfig(data.subsonic, Array.isArray(data.enabledProviders) && data.enabledProviders.includes('subsonic'));
    defaultPlatformForm.value = data.defaultPlatform ?? '';
    await refreshLibrarySources();
    subsonicMessage.value = { tone: 'ok', text: '已保存' };
  } catch (err: any) {
    subsonicMessage.value = { tone: 'warn', text: err?.response?.data?.error ?? 'Subsonic 请求失败' };
  } finally {
    subsonicBusy.value = null;
  }
}

// Populate from the masked GET /api/bot/settings response — secrets never
// round-trip, only hasPassword/hasApiKey.
function applyJellyfinConfig(jf: any) {
  if (!jf || typeof jf !== 'object') return;
  jellyfinForm.serverUrl = typeof jf.serverUrl === 'string' ? jf.serverUrl : '';
  if (jf.authMode === 'userpass' || jf.authMode === 'apikey') jellyfinForm.authMode = jf.authMode;
  jellyfinForm.username = typeof jf.username === 'string' ? jf.username : '';
  jellyfinForm.userId = typeof jf.userId === 'string' ? jf.userId : '';
  jellyfinForm.password = ''; // blank on load; blank on save = unchanged
  jellyfinForm.apiKey = '';
  jellyfinHasPassword.value = Boolean(jf.hasPassword);
  jellyfinHasApiKey.value = Boolean(jf.hasApiKey);
}

async function saveJellyfin() {
  jellyfinSaving.value = true;
  jellyfinMessage.value = '';
  try {
    // enabledProviders is a full-replace field, so only send it when the
    // current list is known — otherwise we'd wipe the other sources.
    const payload: Record<string, unknown> = { jellyfin: { ...jellyfinForm } };
    if (enabledProvidersLoaded.value) {
      const others = enabledProviders.value.filter((p) => p !== 'jellyfin');
      payload.enabledProviders = jellyfinEnabledForm.value ? [...others, 'jellyfin'] : others;
    }
    const res = await axios.post('/api/bot/settings', payload);
    applyJellyfinConfig(res.data?.jellyfin);
    if (Array.isArray(res.data?.enabledProviders)) {
      enabledProviders.value = res.data.enabledProviders;
      jellyfinEnabledForm.value = res.data.enabledProviders.includes('jellyfin');
      enabledProvidersLoaded.value = true;
    }
    // Disabling a source can clear a default that pointed at it (backend
    // reconciles enabledProviders → defaultPlatform); keep the select in sync.
    if (res.data && 'defaultPlatform' in res.data) {
      defaultPlatformForm.value = res.data.defaultPlatform ?? '';
    }
    if (Array.isArray(res.data?.enabledProviders)) void refreshLibrarySources();
    jellyfinMessageTone.value = 'ok';
    jellyfinMessage.value = '已保存';
    await checkAuthStatus();
  } catch (err: any) {
    jellyfinMessageTone.value = 'warn';
    jellyfinMessage.value = err?.response?.status === 403
      ? '没有权限修改设置（需要 bot.manage）'
      : '保存失败，请稍后重试';
  } finally {
    jellyfinSaving.value = false;
  }
}

// Round-trips /System/Info with the CURRENT form values (empty secret fields
// fall back to the stored ones server-side), without touching saved config.
async function testJellyfin() {
  jellyfinTesting.value = true;
  jellyfinMessage.value = '';
  try {
    const res = await axios.post('/api/auth/jellyfin/test', { ...jellyfinForm });
    if (res.data?.ok) {
      jellyfinMessageTone.value = 'ok';
      jellyfinMessage.value = `连接成功：${res.data.serverName ?? 'Jellyfin'} ${res.data.version ?? ''}`;
    } else {
      jellyfinMessageTone.value = 'warn';
      jellyfinMessage.value = `连接失败：${res.data?.error ?? '未知错误'}`;
    }
  } catch (err: any) {
    jellyfinMessageTone.value = 'warn';
    jellyfinMessage.value = err?.response?.status === 403
      ? '没有权限执行平台登录（需要 platform.auth）'
      : '测试请求失败，请稍后重试';
  } finally {
    jellyfinTesting.value = false;
  }
}

// QR state
interface QrState {
  loading: boolean;
  dataUrl: string;
  key: string;
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired';
  pollTimer: ReturnType<typeof setInterval> | null;
}

const neteaseQr = reactive<QrState>({
  loading: false, dataUrl: '', key: '', status: 'waiting', pollTimer: null,
});
const qqQr = reactive<QrState>({
  loading: false, dataUrl: '', key: '', status: 'waiting', pollTimer: null,
});
const bilibiliQr = reactive<QrState>({
  loading: false, dataUrl: '', key: '', status: 'waiting', pollTimer: null,
});
const kugouQr = reactive<QrState>({
  loading: false, dataUrl: '', key: '', status: 'waiting', pollTimer: null,
});

function getQrState(platform: string): QrState {
  if (platform === 'bilibili') return bilibiliQr;
  if (platform === 'kugou') return kugouQr;
  return platform === 'netease' ? neteaseQr : qqQr;
}

async function checkAuthStatus() {
  // allSettled: one slow/unconfigured platform must not hide the others'
  // status (jellyfin probes its server with a real HTTP round-trip).
  const [nRes, qRes, bRes, kRes, jRes] = await Promise.allSettled([
    axios.get('/api/auth/status', { params: { platform: 'netease' } }),
    axios.get('/api/auth/status', { params: { platform: 'qq' } }),
    axios.get('/api/auth/status', { params: { platform: 'bilibili' } }),
    axios.get('/api/auth/status', { params: { platform: 'kugou' } }),
    axios.get('/api/auth/status', { params: { platform: 'jellyfin' } }),
  ]);
  if (nRes.status === 'fulfilled') Object.assign(neteaseAuth, nRes.value.data);
  if (qRes.status === 'fulfilled') Object.assign(qqAuth, qRes.value.data);
  if (bRes.status === 'fulfilled') Object.assign(bilibiliAuth, bRes.value.data);
  if (kRes.status === 'fulfilled') Object.assign(kugouAuth, kRes.value.data);
  if (jRes.status === 'fulfilled') {
    jellyfinAuth.loggedIn = Boolean(jRes.value.data?.loggedIn);
    jellyfinAuth.nickname = jRes.value.data?.nickname ?? '';
  }
}

async function startQrLogin(platform: string) {
  const qr = getQrState(platform);
  if (platform === 'netease') neteaseLoginMode.value = 'qr';
  else if (platform === 'bilibili') bilibiliLoginMode.value = 'qr';
  else if (platform === 'kugou') kugouLoginMode.value = 'qr';
  else qqLoginMode.value = 'qr';

  // Stop existing poll
  if (qr.pollTimer) clearInterval(qr.pollTimer);
  qr.loading = true;
  qr.dataUrl = '';
  qr.status = 'waiting';

  try {
    const res = await axios.post('/api/auth/qrcode', { platform });
    const { qrUrl, qrImg, key } = res.data;
    qr.key = key;

    // Use server-generated QR image if available, otherwise generate client-side
    if (qrImg) {
      qr.dataUrl = qrImg;
    } else {
      // QR codes must be dark-on-light to stay scannable. Do NOT invert the
      // colours for the dark theme: many in-app scanners (notably the Kugou
      // music app) cannot decode a light-on-dark QR, so a themed code looks
      // fine on screen but silently fails to scan. The white quiet-zone frames
      // it cleanly in dark mode anyway.
      qr.dataUrl = await QRCode.toDataURL(qrUrl, {
        width: 200,
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' },
      });
    }

    qr.loading = false;

    // Start polling
    qr.pollTimer = setInterval(() => pollQrStatus(platform), 2000);
  } catch (err) {
    qr.loading = false;
    console.error('QR generation failed:', err);
  }
}

async function pollQrStatus(platform: string) {
  const qr = getQrState(platform);
  if (!qr.key) return;

  try {
    const res = await axios.get('/api/auth/qrcode/status', {
      params: { key: qr.key, platform },
    });
    qr.status = res.data.status;

    if (qr.status === 'confirmed') {
      if (qr.pollTimer) clearInterval(qr.pollTimer);
      qr.pollTimer = null;
      // Refresh auth status
      await checkAuthStatus();
    } else if (qr.status === 'expired') {
      if (qr.pollTimer) clearInterval(qr.pollTimer);
      qr.pollTimer = null;
    }
  } catch {
    // Ignore poll errors
  }
}

async function createBot() {
  if (!newBotName.value || !newBotServer.value) return;
  try {
    const res = await axios.post('/api/bot', {
      name: newBotName.value,
      serverAddress: newBotServer.value,
      serverPort: newBotPort.value || 9987,
      nickname: newBotNickname.value || newBotName.value,
      defaultChannel: newBotChannel.value || undefined,
      channelId: newBotChannelId.value || undefined,
      serverPassword: newBotServerPassword.value || undefined,
      autoStart: false,
    });
    if (newBotAvatar.value && res.data?.id) {
      try {
        await axios.put(`/api/bot/${res.data.id}/avatar`, { dataUrl: newBotAvatar.value });
      } catch (err) {
        console.warn('failed to set avatar on new bot', err);
      }
    }
    newBotName.value = '';
    newBotServer.value = '';
    newBotPort.value = 9987;
    newBotNickname.value = 'MusicBot';
    newBotChannel.value = '';
    newBotChannelId.value = '';
    newBotServerPassword.value = '';
    newBotAvatar.value = null;
    await store.fetchBots();
  } catch {
    // Ignore
  }
}

async function deleteBot(botId: string, botName: string) {
  if (!confirm(`确认删除机器人 "${botName}"？此操作不可撤销。`)) return;
  try {
    await axios.delete(`/api/bot/${botId}`);
    // If deleted bot was the active one, reset activeBotId
    if (store.activeBotId === botId) {
      store.activeBotId = null;
    }
    store.removeBotStatus(botId);
    await store.fetchBots();
  } catch {
    // Ignore
  }
}

async function openEditBot(bot: any) {
  editingBot.value = bot.id;
  editForm.name = bot.name;
  // Fetch saved config to fill all fields
  try {
    const res = await axios.get(`/api/bot/${bot.id}/config`);
    editForm.serverAddress = res.data.serverAddress ?? '';
    editForm.serverPort = res.data.serverPort ?? 9987;
    editForm.nickname = res.data.nickname ?? '';
    editForm.defaultChannel = res.data.defaultChannel ?? '';
    editForm.channelId = res.data.channelId ?? '';
    editForm.channelPassword = res.data.channelPassword ?? '';
    editForm.serverPassword = res.data.serverPassword ?? '';
  } catch {
    // Config not found — use defaults
    editForm.serverAddress = '';
    editForm.serverPort = 9987;
    editForm.nickname = bot.name;
    editForm.defaultChannel = '';
    editForm.channelId = '';
    editForm.channelPassword = '';
    editForm.serverPassword = '';
  }
}

async function saveEditBot() {
  if (!editingBot.value) return;
  try {
    await axios.put(`/api/bot/${editingBot.value}`, editForm);
    editingBot.value = null;
    await store.fetchBots();
  } catch {
    // Ignore
  }
}

async function toggleBot(botId: string, connected: boolean) {
  try {
    if (connected) {
      await axios.post(`/api/bot/${botId}/stop`);
    } else {
      await axios.post(`/api/bot/${botId}/start`);
    }
    await store.fetchBots();
  } catch {
    // Ignore
  }
}

async function saveCookie(platform: string) {
  const cookie = platform === 'bilibili' ? bilibiliCookie.value
    : platform === 'kugou' ? kugouCookie.value
    : platform === 'netease' ? neteaseCookie.value : qqCookie.value;
  if (!cookie) return;
  try {
    await axios.post('/api/auth/cookie', { platform, cookie });
    await checkAuthStatus();
  } catch {
    // Ignore
  }
}

async function savePrefix() {
  // Prefix is saved client-side for now
}

// Idle timeout
const idleTimeout = ref(0);
// Defaults OFF to match the backend default (config.ts getDefaultConfig).
const autoPauseOnEmpty = ref(false);
// Voice ducking defaults OFF and retains 30% of the configured player volume.
const voiceDuckingEnabled = ref(false);
const voiceDuckingVolumePercent = ref(30);
const voiceDuckingLoaded = ref(false);
const voiceDuckingSaving = ref(false);
const voiceDuckingControlsDisabled = computed(
  () => !voiceDuckingLoaded.value || voiceDuckingSaving.value,
);
const voiceDuckingMessage = ref('');
const voiceDuckingMessageTone = ref<'ok' | 'warn'>('ok');
let savedVoiceDucking = { enabled: false, volumePercent: 30 };
let voiceDuckingRequestRevision = 0;
const localAudioEnabled = ref(false);
const savedLocalAudio = ref<boolean | null>(null);
const localAudioSaving = ref(false);
const localAudioError = ref('');
// Saved-queues + play-keeps-queue toggles (#119), both default OFF.
const savedQueuesEnabled = ref(false);
const playKeepsQueue = ref(false);
// Per-user music accounts (#164 follow-up). Admin toggle, default OFF.
const perUserMusicAccounts = ref(false);

function normalizeVoiceDuckingVolume(): number {
  const raw = voiceDuckingVolumePercent.value as number | string;
  const value = raw === '' ? Number.NaN : Number(raw);
  voiceDuckingVolumePercent.value = Number.isFinite(value)
    ? Math.min(100, Math.max(0, value))
    : savedVoiceDucking.volumePercent;
  return voiceDuckingVolumePercent.value;
}

function applyVoiceDuckingConfig(config: unknown) {
  if (!config || typeof config !== 'object') return;
  const value = config as { enabled?: unknown; volumePercent?: unknown };
  voiceDuckingEnabled.value = typeof value.enabled === 'boolean' ? value.enabled : false;
  const percent = value.volumePercent;
  voiceDuckingVolumePercent.value = typeof percent === 'number' && Number.isFinite(percent)
    ? Math.min(100, Math.max(0, percent))
    : 30;
  savedVoiceDucking = {
    enabled: voiceDuckingEnabled.value,
    volumePercent: voiceDuckingVolumePercent.value,
  };
}

async function loadIdleTimeout() {
  const voiceDuckingLoadRevision = voiceDuckingRequestRevision;
  try {
    const res = await axios.get('/api/bot/settings');
    idleTimeout.value = res.data.idleTimeoutMinutes ?? 0;
    autoPauseOnEmpty.value = res.data.autoPauseOnEmpty ?? false;
    // A later save owns the state. Do not let an older GET response overwrite
    // it if this loader is ever re-entered while a POST is in flight.
    if (voiceDuckingLoadRevision === voiceDuckingRequestRevision) {
      applyVoiceDuckingConfig(res.data.voiceDucking ?? { enabled: false, volumePercent: 30 });
      voiceDuckingLoaded.value = true;
      voiceDuckingMessage.value = '';
    }
    if (savedLocalAudio.value === null && typeof res.data.localAudioEnabled === 'boolean') {
      savedLocalAudio.value = localAudioEnabled.value = res.data.localAudioEnabled;
      localAudioError.value = '';
    }
    savedQueuesEnabled.value = res.data.savedQueuesEnabled ?? false;
    playKeepsQueue.value = res.data.playKeepsQueue ?? false;
    perUserMusicAccounts.value = res.data.perUserMusicAccounts ?? false;
    store.savedQueuesEnabled = savedQueuesEnabled.value;
    if (!guestLoaded.value) guestLoaded.value = applyGuestModeFromServer(res.data.guestMode);
    applyAdminGroupsFromServer(res.data.adminGroups);
    applySpotifyConfig(res.data.spotify);
    applyJellyfinConfig(res.data.jellyfin);
    if (Array.isArray(res.data.enabledProviders)) {
      enabledProviders.value = res.data.enabledProviders;
      jellyfinEnabledForm.value = res.data.enabledProviders.includes('jellyfin');
      enabledProvidersLoaded.value = true;
    }
    applySubsonicConfig(res.data.subsonic, Array.isArray(res.data.enabledProviders) && res.data.enabledProviders.includes('subsonic'));
    subsonicLoadFailed.value = !subsonicLoaded.value;
    // null (unset) → "" so the select shows "自动（按优先级）".
    defaultPlatformForm.value = res.data.defaultPlatform ?? '';
    if (typeof res.data.publicUrl === 'string') {
      publicUrlForm.value = res.data.publicUrl;
      store.publicUrl = res.data.publicUrl;
      publicUrlLoaded.value = true;
    }
  } catch {
    if (!subsonicLoaded.value) subsonicLoadFailed.value = true;
    if (!voiceDuckingLoaded.value) {
      voiceDuckingMessageTone.value = 'warn';
      voiceDuckingMessage.value = '语音闪避设置加载失败，请刷新页面重试';
    }
    if (!publicUrlLoaded.value) {
      publicUrlMessage.value = { tone: 'warn', text: '公开访问地址加载失败，请刷新页面重试' };
    }
  } finally {
    if (!guestLoaded.value) guestMessage.value = { tone: 'warn', text: '游客设置加载失败，请刷新页面重试' };
    if (savedLocalAudio.value === null) localAudioError.value = '本地音频设置加载失败，请刷新页面重试';
  }
}

async function saveIdleTimeout() {
  try {
    await axios.post('/api/bot/settings', { idleTimeoutMinutes: idleTimeout.value });
  } catch { /* ignore */ }
}

async function saveAutoPause() {
  try {
    await axios.post('/api/bot/settings', { autoPauseOnEmpty: autoPauseOnEmpty.value });
  } catch { /* ignore */ }
}

async function saveVoiceDucking() {
  if (!voiceDuckingLoaded.value || voiceDuckingSaving.value) return;
  voiceDuckingSaving.value = true;
  voiceDuckingRequestRevision++;
  voiceDuckingMessage.value = '';
  const submitted = {
    enabled: voiceDuckingEnabled.value,
    volumePercent: normalizeVoiceDuckingVolume(),
  };
  try {
    const res = await axios.post('/api/bot/settings', { voiceDucking: submitted });
    applyVoiceDuckingConfig(res.data?.voiceDucking ?? submitted);
    voiceDuckingMessageTone.value = 'ok';
    voiceDuckingMessage.value = '已保存';
  } catch {
    applyVoiceDuckingConfig(savedVoiceDucking);
    voiceDuckingMessageTone.value = 'warn';
    voiceDuckingMessage.value = '保存失败，请稍后重试';
  } finally {
    voiceDuckingSaving.value = false;
  }
}

async function saveLocalAudioEnabled() {
  const previous = savedLocalAudio.value;
  if (previous === null || localAudioSaving.value) return;
  localAudioSaving.value = true;
  localAudioError.value = '';
  try {
    const res = await axios.post('/api/bot/settings', { localAudioEnabled: localAudioEnabled.value });
    if (typeof res.data?.localAudioEnabled !== 'boolean') throw new Error('Invalid local audio response');
    savedLocalAudio.value = localAudioEnabled.value = res.data.localAudioEnabled;
    void store.fetchProviders();
  } catch {
    localAudioEnabled.value = previous;
    localAudioError.value = '本地音频设置保存失败，已恢复上次确认的值，请刷新页面核对';
  } finally {
    localAudioSaving.value = false;
  }
}

async function saveSavedQueuesEnabled() {
  try {
    const res = await axios.post('/api/bot/settings', { savedQueuesEnabled: savedQueuesEnabled.value });
    savedQueuesEnabled.value = res.data.savedQueuesEnabled ?? savedQueuesEnabled.value;
    // Keep the shared store flag (nav gate) in sync without a reload.
    store.savedQueuesEnabled = savedQueuesEnabled.value;
  } catch { /* ignore */ }
}

async function savePlayKeepsQueue() {
  try {
    const res = await axios.post('/api/bot/settings', { playKeepsQueue: playKeepsQueue.value });
    playKeepsQueue.value = res.data.playKeepsQueue ?? playKeepsQueue.value;
  } catch { /* ignore */ }
}

async function savePerUserMusicAccounts() {
  try {
    const res = await axios.post('/api/bot/settings', {
      perUserMusicAccounts: perUserMusicAccounts.value,
    });
    perUserMusicAccounts.value = res.data.perUserMusicAccounts ?? perUserMusicAccounts.value;
  } catch { /* ignore */ }
}

// --- Spotify (Connect) settings (§8) ---
// NOTE: This card's status comes ONLY from /api/spotify/status (playback OAuth
// `authorized`). It is deliberately NOT wired to the player store's
// authStatus.spotify (which reflects /api/auth/status?platform=spotify — the
// separate metadata Web-API login). Keep the two concepts distinct.
const spotifyForm = reactive<SpotifyConfigForm>({
  enabled: false,
  backend: 'auto',
  clientId: '',
  clientSecret: '',
  deviceName: 'TSMusicBot',
  bitrate: 320,
});
const spotifyHasSecret = ref(false);
const spotifyStatus = ref<SpotifyStatus | null>(null);
const spotifySaving = ref(false);
const spotifyConnecting = ref(false);
const spotifyMessage = ref('');
const spotifyMessageTone = ref<'ok' | 'warn'>('ok');

const SPOTIFY_BACKENDS: { value: SpotifyConfigForm['backend']; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'go-librespot', label: 'go-librespot' },
  { value: 'librespot', label: 'librespot' },
];
const SPOTIFY_BITRATES = [96, 160, 320];

const spotifyStatusSummary = computed(() => statusSummary(spotifyStatus.value, spotifyForm.enabled));

// Populate the form from the masked GET /api/bot/settings response. The raw
// clientSecret is write-only and never returned — only `hasClientSecret`.
function applySpotifyConfig(sp: any) {
  if (!sp || typeof sp !== 'object') return;
  spotifyForm.enabled = Boolean(sp.enabled);
  if (sp.backend === 'auto' || sp.backend === 'go-librespot' || sp.backend === 'librespot') {
    spotifyForm.backend = sp.backend;
  }
  spotifyForm.clientId = typeof sp.clientId === 'string' ? sp.clientId : '';
  spotifyForm.deviceName = typeof sp.deviceName === 'string' ? sp.deviceName : '';
  if (typeof sp.bitrate === 'number') spotifyForm.bitrate = sp.bitrate;
  spotifyForm.clientSecret = ''; // always blank on load; blank on save = unchanged
  spotifyHasSecret.value = Boolean(sp.hasClientSecret);
}

async function loadSpotifyStatus() {
  try {
    const res = await axios.get('/api/spotify/status');
    spotifyStatus.value = res.data;
  } catch {
    spotifyStatus.value = null;
  }
}

async function saveSpotify() {
  spotifySaving.value = true;
  try {
    const res = await axios.post('/api/bot/settings', buildSpotifyPayload(spotifyForm));
    applySpotifyConfig(res.data?.spotify);
    await loadSpotifyStatus();
  } catch { /* ignore */ } finally {
    spotifySaving.value = false;
  }
}

async function connectSpotify() {
  spotifyConnecting.value = true;
  spotifyMessage.value = '';
  try {
    const { data } = await axios.get('/api/spotify/login');
    window.location.href = data.url;
  } catch (err: any) {
    spotifyConnecting.value = false;
    spotifyMessageTone.value = 'warn';
    spotifyMessage.value = err?.response?.status === 403
      ? '没有权限执行平台登录（需要 platform.auth）'
      : '无法开始 Spotify 授权，请稍后重试';
  }
}

// On mount, surface the ?spotify=success|error redirect result, then strip the
// param so a refresh doesn't re-show it.
function handleSpotifyRedirect() {
  const r = parseSpotifyRedirect(window.location.search);
  if (!r) return;
  spotifyMessageTone.value = r === 'success' ? 'ok' : 'warn';
  spotifyMessage.value = r === 'success' ? 'Spotify 授权成功' : 'Spotify 授权失败或被取消';
  const url = new URL(window.location.href);
  url.searchParams.delete('spotify');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}

// --- Guest mode (admin only) ---
const GUEST_FLAGS: { token: string; label: string }[] = [
  { token: 'addToQueue', label: '添加到队列末尾' },
  { token: 'uploadLocalAudio', label: '上传本地音频' },
  { token: 'playNext', label: '添加到下一首' },
  { token: 'playNow', label: '立即播放（不清空队列）' },
  { token: 'skip', label: '跳过当前歌曲' },
  { token: 'transport', label: '暂停/继续/进度/音量' },
  { token: 'removeClear', label: '移除/清空队列' },
  { token: 'playMode', label: '切换播放模式 / FM' },
  { token: 'playCollection', label: '播放整个歌单/专辑' },
];
const guestMode = reactive<{ enabled: boolean; botsAll: boolean; selectedBotIds: string[]; permissions: Record<string, boolean> }>({
  enabled: false,
  botsAll: true,
  selectedBotIds: [],
  permissions: { addToQueue: true, uploadLocalAudio: false, playNext: false, playNow: false, skip: false, transport: false, removeClear: false, playMode: false, playCollection: false },
});
const guestLoaded = ref(false);
const guestSaving = ref(false);
const guestControlsDisabled = computed(() => !guestLoaded.value || guestSaving.value);
const guestMessage = ref<{ text: string; tone: 'ok' | 'warn' | 'info' } | null>(null);
let guestRevision = 0;

watch(guestMode, () => {
  if (!guestLoaded.value) return;
  guestRevision++;
  guestMessage.value = { tone: 'info', text: '游客设置有未保存的更改' };
}, { flush: 'sync' });

function applyGuestModeFromServer(gm: any): boolean {
  if (typeof gm?.enabled !== 'boolean' ||
      !(gm.bots === 'all' || (Array.isArray(gm.bots) && gm.bots.every((id: unknown) => typeof id === 'string'))) ||
      !gm.permissions || typeof gm.permissions !== 'object' || Array.isArray(gm.permissions)) return false;
  guestMode.enabled = gm.enabled;
  guestMode.botsAll = gm.bots === 'all';
  guestMode.selectedBotIds = Array.isArray(gm.bots) ? [...gm.bots] : [];
  for (const f of GUEST_FLAGS) {
    guestMode.permissions[f.token] = gm.permissions[f.token] === true;
  }
  return true;
}

function toggleGuestBot(id: string, checked: boolean) {
  const has = guestMode.selectedBotIds.includes(id);
  if (checked && !has) guestMode.selectedBotIds.push(id);
  else if (!checked && has) guestMode.selectedBotIds = guestMode.selectedBotIds.filter((b) => b !== id);
}

async function saveGuestMode() {
  if (!session.isAdmin.value || guestControlsDisabled.value) return;
  const revision = guestRevision;
  guestSaving.value = true;
  guestMessage.value = null;
  try {
    const res = await axios.post('/api/bot/settings', {
      guestMode: {
        enabled: guestMode.enabled,
        bots: guestMode.botsAll ? 'all' : [...guestMode.selectedBotIds],
        permissions: { ...guestMode.permissions },
      },
    });
    if (revision !== guestRevision) return;
    if (!applyGuestModeFromServer(res.data?.guestMode)) throw new Error('Invalid guest settings response');
    guestMessage.value = { tone: 'ok', text: '游客设置已保存' };
  } catch {
    guestMessage.value = { tone: 'warn', text: '游客设置保存失败，已保留当前修改，请重试' };
  } finally {
    guestSaving.value = false;
  }
}

// --- Command permissions (admin only) ---
const adminGroupsText = ref('');
const adminGroupsSaving = ref(false);

function applyAdminGroupsFromServer(groups: unknown) {
  if (Array.isArray(groups)) {
    adminGroupsText.value = groups.filter((g) => typeof g === 'number').join(', ');
  }
}

function parseAdminGroups(text: string): number[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n) && n >= 0);
}

async function saveAdminGroups() {
  adminGroupsSaving.value = true;
  try {
    const res = await axios.post('/api/bot/settings', { adminGroups: parseAdminGroups(adminGroupsText.value) });
    applyAdminGroupsFromServer(res.data?.adminGroups);
  } catch { /* ignore */ } finally {
    adminGroupsSaving.value = false;
  }
}

// --- Public WebUI / OpenProtocol Panel URL ---
const publicUrlForm = ref('');
const publicUrlLoaded = ref(false);
const publicUrlSaving = ref(false);
const publicUrlHelpOpen = ref(false);
const publicUrlMessage = ref<{ tone: 'ok' | 'warn'; text: string } | null>(null);

function onPublicUrlHelpFocusOut(event: FocusEvent) {
  const container = event.currentTarget as HTMLElement | null;
  if (!container?.contains(event.relatedTarget as Node | null)) {
    publicUrlHelpOpen.value = false;
  }
}

function fillCurrentOrigin() {
  if (!publicUrlLoaded.value) return;
  publicUrlForm.value = window.location.origin;
  publicUrlMessage.value = null;
}

async function savePublicUrl() {
  if (!publicUrlLoaded.value || publicUrlSaving.value) return;
  publicUrlSaving.value = true;
  publicUrlMessage.value = null;
  try {
    const res = await axios.post('/api/bot/settings', { publicUrl: publicUrlForm.value });
    const saved = typeof res.data?.publicUrl === 'string' ? res.data.publicUrl : '';
    publicUrlForm.value = saved;
    store.publicUrl = saved;
    publicUrlMessage.value = {
      tone: 'ok',
      text: saved ? '已保存，在线机器人已同步' : '已清空，客户端不再显示面板入口',
    };
  } catch (err: any) {
    publicUrlMessage.value = {
      tone: 'warn',
      text: err?.response?.data?.error || '保存失败，请检查地址格式后重试',
    };
  } finally {
    publicUrlSaving.value = false;
  }
}

// --- Bot Profile config ---
interface ProfileConfig {
  avatarEnabled: boolean;
  descriptionEnabled: boolean;
  nicknameEnabled: boolean;
  awayStatusEnabled: boolean;
  channelDescEnabled: boolean;
  nowPlayingMsgEnabled: boolean;
}

const PROFILE_TOGGLES: ReadonlyArray<{
  key: keyof ProfileConfig;
  label: string;
  hint: string;
  warning: string | null;
}> = [
  { key: 'avatarEnabled',       label: '同步头像',           hint: '使用专辑封面作为 bot 头像',                  warning: null },
  { key: 'descriptionEnabled',  label: '同步个人描述',       hint: '在 bot 简介里显示当前播放的歌曲',            warning: null },
  { key: 'nicknameEnabled',     label: '同步昵称',           hint: 'bot 昵称跟着歌名变化',                       warning: null },
  { key: 'awayStatusEnabled',   label: '走开状态',           hint: '停止播放时把 bot 设为"走开"',               warning: null },
  { key: 'channelDescEnabled',  label: '更新频道描述',       hint: '把"正在播放"信息写入频道描述',             warning: '频道编辑提示音' },
  { key: 'nowPlayingMsgEnabled',label: '推送"正在播放"消息', hint: '切歌时在频道里发一条文字消息',               warning: '新消息提示音' },
];

const profileConfigs = reactive<Record<string, ProfileConfig>>({});
const profileExpanded = reactive<Record<string, boolean>>({});
const profileLoadError = reactive<Record<string, string | null>>({});

async function loadProfileConfig(botId: string) {
  if (profileConfigs[botId]) return;
  profileLoadError[botId] = null;
  try {
    const res = await axios.get(`/api/player/${botId}/profile`);
    // Defensive: a 200 response with non-object body (empty / proxy
    // injection / etc.) would otherwise leave the row stuck on
    // "加载中..." because profileConfigs[botId] would be falsy.
    if (!res.data || typeof res.data !== 'object' || typeof res.data.avatarEnabled !== 'boolean') {
      profileLoadError[botId] = '响应格式异常';
      return;
    }
    profileConfigs[botId] = res.data;
  } catch (err: any) {
    profileLoadError[botId] = err?.response?.status === 404
      ? '机器人未加载'
      : '加载失败，请重试';
  }
}

function toggleProfileExpanded(botId: string) {
  profileExpanded[botId] = !profileExpanded[botId];
  if (profileExpanded[botId]) loadProfileConfig(botId);
}

async function updateProfile(botId: string, key: keyof ProfileConfig, value: boolean) {
  const cfg = profileConfigs[botId];
  if (!cfg) return;
  const prev = cfg[key];
  cfg[key] = value; // optimistic
  try {
    const res = await axios.put(`/api/player/${botId}/profile`, { [key]: value });
    profileConfigs[botId] = res.data;
  } catch {
    cfg[key] = prev; // revert
  }
}

// --- User Management ---
const session = useSession();
const { can } = session;
const accentSaving = ref(false);
const accentSaveError = ref('');
const guestSavedAccent = ref(readGuestAccent());
const accentDirty = computed(() => store.accentColor !==
  (session.isGuest.value ? guestSavedAccent.value : session.currentUser.value?.accentColor ?? DEFAULT_ACCENT));
async function saveAccent() {
  if (accentSaving.value) return;
  const color = store.accentColor;
  chooseAccent(color);
  accentSaving.value = true;
  accentSaveError.value = '';
  try {
    if (session.isGuest.value) {
      store.saveGuestAccentColor();
      guestSavedAccent.value = color;
    } else {
      await session.saveAccentColor(color);
    }
  } catch (error) {
    accentSaveError.value = (error as Error).message;
  } finally {
    accentSaving.value = false;
  }
}

// Navigation mirrors section permissions; hidden sections keep their form state.
const settingsCategories = [
  { id: 'bots', title: '机器人', summary: '实例与 TeamSpeak 配置', icon: 'mdi:robot-outline', description: '创建和管理机器人实例，配置服务器连接与 TeamSpeak 展示行为。' },
  { id: 'music', title: '音乐平台', summary: '平台登录与音乐库连接', icon: 'mdi:music-box-multiple-outline', description: '登录音乐平台、连接自建音乐库或配置 Spotify 播放。' },
  { id: 'playback', title: '播放与音质', summary: '音源、音质与播放行为', icon: 'mdi:tune-variant', description: '设置默认音乐来源、播放音质，以及闲置退出和语音压低等行为。' },
  { id: 'commands', title: '聊天命令', summary: '命令前缀与使用权限', icon: 'mdi:console-line', description: '设置 TeamSpeak 聊天命令的触发前缀，以及命令使用权限。' },
  { id: 'access', title: '用户与权限', summary: '成员管理与游客访问', icon: 'mdi:shield-account-outline', description: '管理成员账户和权限，设置游客可以访问和操作的功能。' },
  { id: 'account', title: '个人账户', summary: '信息、密码与 API 密钥', icon: 'mdi:account-circle-outline', description: '查看账户信息、修改密码，以及管理个人音乐账号和 API 密钥。' },
  { id: 'appearance', title: '外观', summary: '主题模式与自定义强调色', icon: 'mdi:palette-outline', description: '选择适合你的主题模式和强调色，让日常使用更舒适。' },
  { id: 'audit', title: '操作审计', summary: '操作记录与变更追踪', icon: 'mdi:clipboard-text-clock-outline', description: '查看账户与管理操作记录，了解谁在什么时间进行了变更。' },
] as const;
type SettingsCategoryId = typeof settingsCategories[number]['id'];
const categoryHeader = ref<HTMLElement | null>(null);
const visibleCategories = computed(() => settingsCategories.filter((category) => {
  if (session.isGuest.value) return category.id === 'appearance';
  if (category.id === 'bots') return can('bot.manage');
  if (category.id === 'music') return can('platform.auth') || can('bot.manage');
  if (category.id === 'playback') return can('bot.manage') || can('quality');
  if (category.id === 'access' || category.id === 'audit') return session.isAdmin.value;
  return true;
}));
const activeCategory = ref<SettingsCategoryId>(visibleCategories.value[0]!.id);
const currentCategory = computed(() => visibleCategories.value.find((category) => category.id === activeCategory.value) ?? visibleCategories.value[0]!);
watch(visibleCategories, (categories) => {
  if (!categories.some((category) => category.id === activeCategory.value)) activeCategory.value = categories[0]!.id;
});
async function selectCategory(id: SettingsCategoryId) {
  activeCategory.value = id;
  await nextTick();
  categoryHeader.value?.focus({ preventScroll: true });
}

// --- Own password change (available to all authenticated users) ---
const ownPw = reactive({ old: '', new: '', confirm: '' });
const ownPwError = ref('');
const ownPwSuccess = ref('');
const changingOwnPw = ref(false);

async function onChangeOwnPassword() {
  ownPwError.value = '';
  ownPwSuccess.value = '';
  if (ownPw.new !== ownPw.confirm) {
    ownPwError.value = '两次输入的新密码不一致';
    return;
  }
  if (ownPw.new.length < 8) {
    ownPwError.value = '新密码至少 8 位';
    return;
  }
  changingOwnPw.value = true;
  try {
    const res = await fetch('/api/session/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword: ownPw.old, newPassword: ownPw.new }),
    });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    ownPw.old = '';
    ownPw.new = '';
    ownPw.confirm = '';
    ownPwSuccess.value = '密码已更新';
    // The server kills other sessions but keeps the current one. No reload needed.
  } catch (e) {
    ownPwError.value = (e as Error).message;
  } finally {
    changingOwnPw.value = false;
  }
}

interface UserListEntry { id: string; username: string; createdAt: number; role: 'admin' | 'member' }
const userList = ref<UserListEntry[]>([]);
const userLoadError = ref('');
const userMutationError = ref('');
const newUser = reactive({ username: '', password: '', role: 'member' as 'admin' | 'member' });
const creatingUser = ref(false);
const resetTarget = ref<UserListEntry | null>(null);
const resetPassword = ref('');
const resetError = ref('');
const resettingPw = ref(false);
const changingRoleId = ref<string | null>(null);

function isLastAdmin(u: UserListEntry): boolean {
  if (u.role !== 'admin') return false;
  const adminCount = userList.value.filter((x) => x.role === 'admin').length;
  return adminCount <= 1;
}

async function onToggleRole(u: UserListEntry) {
  const newRole = u.role === 'admin' ? 'member' : 'admin';
  if (!confirm(`确认将 ${u.username} 切换为${newRole === 'admin' ? '管理员' : '成员'}？`)) return;
  userMutationError.value = '';
  changingRoleId.value = u.id;
  try {
    const res = await fetch(`/api/users/${u.id}/role`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: newRole }),
    });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    await loadUsers();
  } catch (e) {
    userMutationError.value = (e as Error).message;
  } finally {
    changingRoleId.value = null;
  }
}

async function loadUsers() {
  userLoadError.value = '';
  try {
    const res = await fetch('/api/users');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    userList.value = body.users ?? [];
  } catch (e) {
    userLoadError.value = (e as Error).message;
  }
}

async function onCreateUser() {
  userMutationError.value = '';
  creatingUser.value = true;
  try {
    const res = await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: newUser.username, password: newUser.password, role: newUser.role }),
    });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    newUser.username = '';
    newUser.password = '';
    newUser.role = 'member';
    await loadUsers();
  } catch (e) {
    userMutationError.value = (e as Error).message;
  } finally {
    creatingUser.value = false;
  }
}

async function onDeleteUser(u: UserListEntry) {
  if (!confirm(`确认删除用户 ${u.username}？`)) return;
  userMutationError.value = '';
  try {
    const res = await fetch(`/api/users/${u.id}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    await loadUsers();
  } catch (e) {
    userMutationError.value = (e as Error).message;
  }
}

function openResetPassword(u: UserListEntry) {
  resetTarget.value = u;
  resetPassword.value = '';
  resetError.value = '';
}

async function onConfirmReset() {
  if (!resetTarget.value) return;
  if (resetPassword.value.length < 8) {
    resetError.value = '密码至少 8 位';
    return;
  }
  resettingPw.value = true;
  resetError.value = '';
  try {
    const res = await fetch(`/api/users/${resetTarget.value.id}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword: resetPassword.value }),
    });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    resetTarget.value = null;
  } catch (e) {
    resetError.value = (e as Error).message;
  } finally {
    resettingPw.value = false;
  }
}

// --- API Keys management ---
interface ApiKeyEntry { id: string; name: string; keyPrefix: string; createdAt: number; lastUsedAt: number | null }
const apiKeyList = ref<ApiKeyEntry[]>([]);
const apiKeyLoadError = ref('');
const apiKeyMutationError = ref('');
const newApiKeyName = ref('');
const creatingApiKey = ref(false);
const createdKey = ref<{ key: ApiKeyEntry; rawKey: string } | null>(null);
const keyCopied = ref(false);

async function loadApiKeys() {
  apiKeyLoadError.value = '';
  try {
    const res = await fetch('/api/keys');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    apiKeyList.value = body.keys ?? [];
  } catch (e) {
    apiKeyLoadError.value = (e as Error).message;
  }
}

async function onCreateApiKey() {
  const name = newApiKeyName.value.trim();
  if (!name) return;
  apiKeyMutationError.value = '';
  creatingApiKey.value = true;
  try {
    const res = await fetch('/api/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    createdKey.value = body;
    keyCopied.value = false;
    newApiKeyName.value = '';
    await loadApiKeys();
  } catch (e) {
    apiKeyMutationError.value = (e as Error).message;
  } finally {
    creatingApiKey.value = false;
  }
}

async function onRevokeApiKey(k: ApiKeyEntry) {
  if (!confirm(`确认吊销 API Key「${k.name}」？使用它的集成将立即失效。`)) return;
  apiKeyMutationError.value = '';
  try {
    const res = await fetch(`/api/keys/${k.id}`, { method: 'DELETE' });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    await loadApiKeys();
  } catch (e) {
    apiKeyMutationError.value = (e as Error).message;
  }
}

async function copyCreatedKey() {
  if (!createdKey.value) return;
  const text = createdKey.value.rawKey;
  try {
    await navigator.clipboard.writeText(text);
    keyCopied.value = true;
  } catch {
    // Clipboard API is unavailable on non-secure origins — fall back to a
    // temporary textarea + execCommand.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      keyCopied.value = document.execCommand('copy');
    } finally {
      document.body.removeChild(ta);
    }
  }
}

// --- Per-user permission editor (members only) ---
const CAPABILITIES: { token: string; label: string }[] = [
  { token: 'player.control', label: '播放控制' },
  { token: 'player.queue', label: '队列管理' },
  { token: 'bot.manage', label: '机器人管理' },
  { token: 'platform.auth', label: '平台登录凭据' },
  { token: 'quality', label: '音质设置' },
];

const permEditingId = ref<string | null>(null);
const djEditingId = ref<string | null>(null);
const permLoading = ref(false);
const permSaving = ref(false);
const permError = ref('');
const permDraft = reactive<{ capabilities: string[]; botsAll: boolean; selectedBotIds: string[] }>({
  capabilities: [],
  botsAll: true,
  selectedBotIds: [],
});

async function onTogglePermEditor(u: UserListEntry) {
  if (permEditingId.value === u.id) {
    permEditingId.value = null;
    return;
  }
  permEditingId.value = u.id;
  permError.value = '';
  permLoading.value = true;
  permDraft.capabilities = [];
  permDraft.botsAll = true;
  permDraft.selectedBotIds = [];
  try {
    const res = await fetch(`/api/users/${u.id}/permissions`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    permDraft.capabilities = Array.isArray(body.capabilities) ? [...body.capabilities] : [];
    if (body.bots === 'all') {
      permDraft.botsAll = true;
      permDraft.selectedBotIds = [];
    } else {
      permDraft.botsAll = false;
      permDraft.selectedBotIds = Array.isArray(body.bots) ? [...body.bots] : [];
    }
  } catch (e) {
    permError.value = (e as Error).message;
  } finally {
    permLoading.value = false;
  }
}

function toggleCapability(token: string, checked: boolean) {
  const has = permDraft.capabilities.includes(token);
  if (checked && !has) permDraft.capabilities.push(token);
  else if (!checked && has) permDraft.capabilities = permDraft.capabilities.filter((t) => t !== token);
}

function toggleBotSelection(id: string, checked: boolean) {
  const has = permDraft.selectedBotIds.includes(id);
  if (checked && !has) permDraft.selectedBotIds.push(id);
  else if (!checked && has) permDraft.selectedBotIds = permDraft.selectedBotIds.filter((b) => b !== id);
}

async function onSavePermissions(u: UserListEntry) {
  permSaving.value = true;
  permError.value = '';
  try {
    const res = await fetch(`/api/users/${u.id}/permissions`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        capabilities: [...permDraft.capabilities],
        bots: permDraft.botsAll ? 'all' : [...permDraft.selectedBotIds],
      }),
    });
    if (!res.ok && res.status !== 204) {
      const b = await res.json().catch(() => ({}));
      throw new Error(b.error ?? `HTTP ${res.status}`);
    }
    permEditingId.value = null;
  } catch (e) {
    permError.value = (e as Error).message;
  } finally {
    permSaving.value = false;
  }
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// --- Audit Log ---
interface AuditEntry {
  id: number;
  timestamp: number;
  actorId: string | null;
  actorUsername: string | null;
  targetUserId: string | null;
  targetUsername: string | null;
  action: string;
}

const auditEntries = ref<AuditEntry[]>([]);
const auditLoadError = ref('');
const auditLoading = ref(false);

async function loadAudit() {
  auditLoadError.value = '';
  auditLoading.value = true;
  try {
    const res = await fetch('/api/audit?limit=100');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    auditEntries.value = body.entries ?? [];
  } catch (e) {
    auditLoadError.value = (e as Error).message;
  } finally {
    auditLoading.value = false;
  }
}

function formatDateTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function describeAction(e: AuditEntry): string {
  const target = e.targetUsername ?? e.targetUserId ?? '—';
  switch (e.action) {
    case 'admin.first_created':     return `创建首位管理员 ${target}`;
    case 'user.created':            return `创建用户 ${target}`;
    case 'user.deleted':            return `删除用户 ${target}`;
    case 'user.password_reset':     return `重置 ${target} 的密码`;
    case 'user.password_changed':   return `修改自己的密码`;
    case 'user.role_changed':       return `变更 ${target} 的角色`;
    case 'user.permissions_changed': return `权限变更 → ${target}`;
    case 'user.dj_granted':          return `授予临时 DJ → ${target}`;
    case 'user.dj_revoked':          return `撤销临时 DJ → ${target}`;
    case 'api_key.created':          return `${target} 生成 API Key`;
    case 'api_key.deleted':          return `${target} 吊销 API Key`;
    default:                        return `${e.action} → ${target}`;
  }
}

function auditActionClass(action: string): string {
  if (action === 'user.deleted') return 'audit-action-danger';
  if (action === 'user.password_reset' || action === 'user.password_changed' || action === 'api_key.deleted') return 'audit-action-warn';
  return 'audit-action-ok';
}

onMounted(() => {
  if (session.isGuest.value) return;
  store.fetchBots(); // Refresh bot status on page visit
  checkAuthStatus();
  loadQuality();
  loadIdleTimeout(); // also populates the Spotify config form (same endpoint)
  loadSpotifyStatus();
  handleSpotifyRedirect();
  loadApiKeys();
  if (session.isAdmin.value) {
    loadUsers();
    loadAudit();
  }
});

onUnmounted(() => {
  if (neteaseQr.pollTimer) clearInterval(neteaseQr.pollTimer);
  if (qqQr.pollTimer) clearInterval(qqQr.pollTimer);
  if (bilibiliQr.pollTimer) clearInterval(bilibiliQr.pollTimer);
  if (kugouQr.pollTimer) clearInterval(kugouQr.pollTimer);
});
</script>

<style lang="scss" scoped>
.accent-setting { margin-top: 24px; padding-top: 24px; border-top: 1px solid var(--border-color); }
.accent-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; }
.accent-title svg { font-size: 18px; color: var(--text-secondary); }
.accent-hint { margin: 8px 0 16px; font-size: 12px; line-height: 1.6; color: var(--text-secondary); }
.accent-presets { display: flex; gap: 10px; flex-wrap: wrap; }
.accent-preset {
  display: flex; flex-direction: column; align-items: center; gap: 8px;
  padding: 10px; min-width: 68px; border: 1px solid transparent;
  border-radius: var(--radius-md); background: transparent;
  color: var(--text-secondary); font-size: 12px; cursor: pointer;
  &:hover { background: var(--hover-bg); }
  &.selected { border-color: var(--color-primary); background: var(--color-primary-10); color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
}
.accent-swatch { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; font-size: 20px; border: 1px solid var(--border-color); }
.accent-custom { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; margin-top: 20px; }
.accent-reset { font-size: 12px; color: var(--text-secondary); padding: 8px 0; cursor: pointer; &:hover { color: var(--text-primary); } }
.accent-feedback { margin: 12px 0 0; font-size: 12px; color: var(--text-tertiary); &.invalid { color: #e26a6a; } }
.accent-save-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-top: 20px; font-size: 12px; color: var(--text-secondary); }
.accent-save-row button:disabled { opacity: 0.5; cursor: default; }

.settings-page {
  overflow-anchor: none;
  max-width: 1240px;
  margin: 0 auto;
}

.settings-header { margin-bottom: 28px; }
.settings-eyebrow {
  margin-bottom: 8px;
  color: var(--text-tertiary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 1px;
}
.settings-intro {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.6;
}
.settings-layout {
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 32px;
  align-items: start;
}
.settings-sidebar {
  position: sticky;
  top: calc(var(--navbar-height) + 24px);
  max-height: calc(100dvh - var(--navbar-height) - var(--player-height) - 48px);
  overflow-y: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar { display: none; }
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  background: var(--bg-card);
}
.settings-nav-label {
  padding: 8px 12px 12px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-tertiary);
  letter-spacing: 1px;
}
.settings-nav { display: flex; flex-direction: column; gap: 4px; }
.settings-nav-item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-secondary);
  text-align: left;
  cursor: pointer;
  transition: background var(--transition-fast), color var(--transition-fast);

  &:hover { background: var(--hover-bg); color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--color-primary); outline-offset: 2px; }
  &.active {
    background: var(--color-primary-10);
    border-color: var(--color-primary-15);
    color: var(--color-primary);
    .settings-nav-description { color: var(--text-secondary); }
    .settings-nav-arrow { opacity: 1; }
  }
}
.settings-nav-icon { font-size: 22px; flex-shrink: 0; }
.settings-nav-copy { display: flex; flex: 1; flex-direction: column; min-width: 0; gap: 5px; }
.settings-nav-title { font-size: 14px; font-weight: 600; }
.settings-nav-description { font-size: 11px; line-height: 1.5; color: var(--text-tertiary); }
.settings-nav-arrow { font-size: 18px; opacity: 0; flex-shrink: 0; }
.settings-content { min-width: 0; }
.category-header {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 4px 0 24px;
  margin-bottom: 24px;
  border-bottom: 1px solid var(--border-color);
  scroll-margin-top: calc(var(--navbar-height) + 24px);
  outline: none;

  h2 { font-size: 22px; font-weight: 700; margin: 0; }
  p { margin: 6px 0 0; font-size: 13px; color: var(--text-secondary); line-height: 1.6; }
}
.category-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 48px;
  height: 48px;
  font-size: 25px;
  border-radius: 12px;
  background: var(--color-primary-10);
  color: var(--color-primary);
}

@media (max-width: 1100px) and (min-width: 769px) {
  .settings-layout { grid-template-columns: 230px minmax(0, 1fr); gap: 24px; }
  .settings-nav-item { gap: 8px; padding: 10px 8px; }
}
@media (max-width: 768px) {
  .settings-header { margin-bottom: 20px; }
  .settings-layout { grid-template-columns: minmax(0, 1fr); gap: 24px; }
  .settings-sidebar { position: static; max-height: none; padding: 8px; overflow: hidden; }
  .settings-nav-label { padding: 4px 8px 10px; }
  .settings-nav {
    flex-direction: row;
    overflow-x: auto;
    padding: 2px 2px 6px;
    scrollbar-width: none;
    &::-webkit-scrollbar { display: none; }
  }
  .settings-nav-item { flex: 0 0 auto; width: auto; gap: 8px; padding: 10px 12px; }
  .settings-nav-title { white-space: nowrap; }
  .settings-nav-description, .settings-nav-arrow { display: none; }
  .settings-nav-icon { font-size: 19px; }
  .category-header {
    gap: 12px;
    padding-bottom: 20px;
    margin-bottom: 20px;
    scroll-margin-top: calc(var(--navbar-height) + 136px);
  }
  .category-header h2 { font-size: 20px; }
}

.back-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  opacity: 0.7;
  margin-bottom: 16px;
  transition: opacity var(--transition-fast);
  &:hover { opacity: 1; }
}

.page-title {
  font-size: 28px;
  font-weight: 800;
  margin-bottom: 0;
}

.settings-section {
  margin-bottom: 20px;
  padding: 24px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
}

.section-title {
  font-size: 18px;
  font-weight: 700;
  margin-bottom: 16px;
}

.section-title-help {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.help-tip {
  display: inline-flex;
  align-items: center;
}

.help-tip-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-full);
  color: var(--text-tertiary);
  font-size: 16px;
  transition: color var(--transition-fast);

  &:hover,
  &:focus-visible {
    color: var(--text-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
}

.help-popover {
  position: absolute;
  left: 0;
  top: calc(100% + 6px);
  z-index: 30;
  width: min(340px, calc(100vw - 64px));
  padding: 10px 12px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-dropdown);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.55;
  color: var(--text-secondary);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.15s ease, visibility 0.15s ease;

  &::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: -10px;
    height: 10px;
  }

  a {
    color: var(--text-primary);
    font-weight: 500;
    text-decoration: underline;
    text-underline-offset: 2px;

    &:hover {
      color: var(--color-primary);
    }
  }
}

.help-tip:hover .help-popover,
.help-tip.open .help-popover,
.help-tip:focus-within .help-popover {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}

.public-url-row {
  max-width: 640px;

  .btn-secondary {
    white-space: nowrap;
  }
}

.subsection-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 12px;
  margin-top: 16px;
}

.setting-row {
  margin-bottom: 16px;
}

.setting-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 500;
  margin-bottom: 8px;
}

.setting-icon {
  font-size: 18px;
  opacity: 0.6;
}

.theme-options { display: flex; flex-wrap: wrap; gap: 6px; }
.theme-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 20px;
  background: var(--hover-bg);
  border-radius: var(--radius-md);
  font-size: 13px;
  font-weight: 600;
  transition: all var(--transition-fast);
  &:hover { background: var(--color-primary); color: var(--color-on-primary); }
  &[aria-pressed='true'] { background: var(--color-primary-15); color: var(--color-primary); box-shadow: inset 0 0 0 1px var(--color-primary); }
}

// Bot management
.bot-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bot-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  background: var(--hover-bg);
  border-radius: var(--radius-md);
}

.bot-info {
  display: flex;
  align-items: center;
  gap: 12px;
}

.bot-name {
  font-size: 14px;
  font-weight: 500;
}

.bot-status {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--border-color);
  color: var(--text-tertiary);
  &.online {
    background: var(--color-primary-15);
    color: var(--color-primary);
  }
  &.playing {
    background: var(--color-online-15);
    color: var(--color-online);
  }
  &.paused {
    background: var(--color-paused-15);
    color: var(--color-paused);
  }
}

// Account cards
.account-card {
  margin-bottom: 20px;
  padding: 20px;
  background: var(--hover-bg);
  border-radius: var(--radius-md);
}

.account-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}

.account-icon {
  font-size: 28px;
  color: var(--color-primary);

  &.bilibili-icon {
    color: var(--brand-bilibili);
  }

  &.kugou-icon {
    color: var(--brand-kugou);
  }

  &.jellyfin-icon {
    color: var(--brand-jellyfin);
  }
}

.account-name {
  font-size: 15px;
  font-weight: 600;
}

.account-status {
  font-size: 12px;
  color: var(--text-tertiary);
  &.logged { color: var(--color-online); }
}

.login-methods {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}

.login-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 500;
  transition: all var(--transition-fast);

  &:hover { border-color: var(--color-primary); color: var(--color-primary); }
  &.active {
    background: var(--color-primary-10);
    border-color: var(--color-primary);
    color: var(--color-primary);
  }
  &:disabled { opacity: 0.5; cursor: not-allowed; }
}

// QR code
.qr-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px 0;
}

.qr-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 14px;
}

.qr-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}

.qr-image {
  width: 200px;
  height: 200px;
  border-radius: var(--radius-md);
  border: 2px solid var(--border-color);
}

.qr-status {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
  padding: 8px 16px;
  border-radius: var(--radius-sm);
  background: var(--bg-card);

  &.scanned { color: #ff9800; background: rgba(255, 152, 0, 0.1); }
  &.confirmed { color: #4caf50; background: rgba(76, 175, 80, 0.1); }
  &.expired { color: #f44336; background: rgba(244, 67, 54, 0.1); }
}

.btn-link {
  color: var(--color-primary);
  font-size: 13px;
  font-weight: 600;
  text-decoration: underline;
  margin-left: 8px;
}

// Cookie section
.cookie-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.btn-save {
  align-self: flex-end;
}

// --- Spotify (Connect) card ---
.spotify-disclaimer {
  font-size: 13px;
  line-height: 1.6;
  color: var(--color-paused);
  background: var(--color-paused-15);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  margin: -4px 0 16px;
}

.spotify-icon { color: #1db954; }

.account-status {
  &.tone-ok { color: var(--color-online); }
  &.tone-warn { color: var(--color-paused); }
  &.tone-off { color: var(--text-tertiary); }
}

.spotify-toggle { padding-top: 0; margin-bottom: 4px; }
.spotify-row { margin-top: 4px; }
.subsonic-fields { border: 0; margin: 0; padding: 0; min-inline-size: 0; }

.spotify-btn-group {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.spotify-choice {
  padding: 8px 16px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--transition-fast);

  &:hover { border-color: var(--color-primary); color: var(--color-primary); }
  &.active {
    background: var(--color-primary-10);
    border-color: var(--color-primary);
    color: var(--color-primary);
  }
}

.spotify-secret-hint {
  margin-left: 8px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-tertiary);
  &.set { color: var(--color-online); }
}

.spotify-actions {
  display: flex;
  gap: 10px;
  margin-top: 8px;
}

.spotify-connect {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.spotify-message {
  margin: 10px 0 0;
  font-size: 13px;
  &.tone-ok { color: var(--color-online); }
  &.tone-warn { color: #e26a6a; }
}

// Shared
.form-row {
  display: flex;
  gap: 8px;
}

.input {
  flex: 1;
  padding: 10px 14px;
  background: var(--hover-bg);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
  outline: none;
  &:focus { border-color: var(--color-primary); }
  &.disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

.input-sm { max-width: 80px; }

// The default-source picker holds full source names ("网易云音乐"), so it needs
// more room than the 80px .input-sm cap.
.default-source-select {
  max-width: none;
  flex: 0 0 160px;
}

.textarea {
  width: 100%;
  padding: 10px 14px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: inherit;
  font-size: 13px;
  outline: none;
  resize: vertical;
  &:focus { border-color: var(--color-primary); }
}

.quality-options {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.quality-btn {
  padding: 12px;
  background: var(--hover-bg);
  border: 2px solid transparent;
  border-radius: var(--radius-md);
  text-align: center;
  transition: all var(--transition-fast);
  cursor: pointer;

  &:hover { border-color: var(--border-color); }
  &.active {
    border-color: var(--color-primary);
    background: var(--color-primary-10);
  }
}

.quality-name {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 2px;
}

.quality-desc {
  font-size: 11px;
  color: var(--text-tertiary);
}

.prefix-input-wrap {
  display: flex;
  gap: 8px;
  align-items: center;
}

.btn-primary {
  padding: 10px 20px;
  background: var(--color-primary);
  color: var(--color-on-primary);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  transition: transform var(--transition-fast);
  &:hover { transform: scale(1.02); }
  &:active { transform: scale(0.98); }
}

.btn-sm {
  padding: 6px 14px;
  background: var(--hover-bg);
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 600;
  transition: all var(--transition-fast);
  &:hover { background: var(--color-primary); color: var(--color-on-primary); }
}

.btn-edit {
  padding: 6px 8px;
  font-size: 14px;
}

.btn-delete {
  padding: 6px 8px;
  font-size: 14px;
  &:hover { background: #f44336; color: white; }
}

.btn-secondary {
  padding: 10px 20px;
  background: var(--hover-bg);
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 600;
}

.bot-actions {
  display: flex;
  gap: 6px;
  align-items: center;
}

.create-bot {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--border-color);
}

.create-instance-layout {
  display: grid;
  grid-template-columns: 168px minmax(0, 1fr);
  gap: 28px;
  align-items: start;
}

.create-instance-avatar {
  padding: 18px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  background: var(--bg-card);
  text-align: center;
  .create-avatar-title { margin-bottom: 18px; font-size: 13px; font-weight: 600; }
  .create-avatar-title span { margin-left: 4px; font-size: 11px; font-weight: 400; color: var(--text-tertiary); }
  :deep(.avatar-upload) { align-items: center; gap: 12px; }
  :deep(.preview) { width: 120px; height: 120px; border: 1px solid var(--border-color); }
  :deep(.preview.empty svg) { font-size: 64px; }
  :deep(.hint) { font-size: 11px; line-height: 1.6; }
}

.create-instance-fields { min-width: 0; }
.create-field-section {
  margin-bottom: 22px;
  h4 { margin: 0 0 12px; font-size: 13px; font-weight: 600; }
  .form-group { min-width: 0; margin: 0; }
  .input { width: 100%; min-width: 0; box-sizing: border-box; }
}
.create-field-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 16px; }
.create-server-grid { grid-template-columns: minmax(0, 1fr) 100px; }
.create-field-wide { grid-column: 1 / -1; }
.create-field-hint { margin: 8px 0 0; font-size: 11px; color: var(--text-tertiary); }
.create-instance-actions { display: flex; justify-content: flex-end; padding-top: 16px; border-top: 1px solid var(--border-color); }

@media (max-width: 1100px) and (min-width: 769px) {
  .create-instance-layout { grid-template-columns: 144px minmax(0, 1fr); gap: 20px; }
  .create-field-grid { grid-template-columns: minmax(0, 1fr); }
  .create-server-grid { grid-template-columns: minmax(0, 1fr) 90px; }
}

@media (max-width: 600px) {
  .create-instance-layout { grid-template-columns: minmax(0, 1fr); gap: 22px; }
  .create-instance-avatar { justify-self: start; width: 168px; box-sizing: border-box; }
  .create-field-grid { grid-template-columns: minmax(0, 1fr); }
  .create-server-grid { grid-template-columns: minmax(0, 1fr) 86px; gap: 12px; }
}

.form-group {
  margin-bottom: 12px;
  label {
    display: block;
    font-size: 12px;
    font-weight: 600;
    margin-bottom: 4px;
    opacity: 0.7;
  }
}

.edit-modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
}

.edit-modal {
  background: var(--bg-secondary);
  border-radius: var(--radius-lg);
  padding: 28px;
  width: 480px;
  max-width: 90vw;
  max-height: 80vh;
  overflow-y: auto;
}

.modal-title {
  font-size: 20px;
  font-weight: 700;
  margin-bottom: 20px;
}

.modal-actions {
  display: flex;
  gap: 10px;
  justify-content: flex-end;
  margin-top: 20px;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

// --- Bot Profile section ---
.profile-section-hint {
  font-size: 13px;
  color: var(--text-secondary);
  margin: -8px 0 16px;
  line-height: 1.5;
}

// --- Music account pool (admin) ---
.pool-wrap {
  margin-top: 8px;
  padding-top: 12px;
  border-top: 1px dashed var(--border-color);
}

.pool-title {
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 4px;
}

.pool-hint {
  font-size: 12px;
  color: var(--text-tertiary);
  line-height: 1.5;
  margin-bottom: 8px;
}

.empty-hint {
  font-size: 13px;
  color: var(--text-tertiary);
  padding: 12px;
}

.profile-bot-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.profile-bot {
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.profile-bot-header {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  background: transparent;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
  transition: background var(--transition-fast);

  &:hover { background: var(--hover-bg); }
  &.expanded { background: var(--hover-bg); }
}

.profile-bot-name {
  flex: 1;
  text-align: left;
}

.profile-toggles {
  display: flex;
  flex-direction: column;
  padding: 0 16px 8px;
  border-top: 1px solid var(--border-color);
}

.profile-loading {
  padding: 16px 0;
  font-size: 13px;
  color: var(--text-tertiary);
  text-align: center;
}

.profile-error {
  color: var(--brand-netease); // re-uses red brand color for error state

  .btn-link {
    margin-left: 8px;
    font-size: 13px;
    color: var(--color-primary);
    text-decoration: underline;
    background: transparent;
    cursor: pointer;
  }
}

.profile-toggle {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--border-color);
  cursor: pointer;

  &:last-child { border-bottom: none; }
}

.profile-toggle-text {
  flex: 1;
  min-width: 0;
}

.profile-toggle-label {
  font-size: 14px;
  font-weight: 500;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  line-height: 1.3;
}

.profile-warn-tag {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 6px;
  background: var(--color-paused-15);
  color: var(--color-paused);
  border-radius: var(--radius-xs);
  white-space: nowrap;
}

.profile-toggle-hint {
  font-size: 12px;
  color: var(--text-tertiary);
  margin-top: 4px;
  line-height: 1.4;
}

.profile-toggle-switch {
  flex-shrink: 0;
  appearance: none;
  -webkit-appearance: none;
  width: 40px;
  height: 22px;
  border-radius: 999px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  position: relative;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
  margin: 0;

  &::before {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--text-secondary);
    transition: transform var(--transition-fast), background var(--transition-fast);
  }

  &:checked {
    background: var(--color-primary);
    border-color: var(--color-primary);

    &::before {
      transform: translateX(18px);
      background: white;
    }
  }
}

.profile-toggle-static {
  cursor: default;
  align-items: flex-start;
}

// Standalone toggle inside 行为设置 (not part of a bordered list)
.behavior-toggle {
  border-bottom: none;
  padding-top: 4px;
}

.voice-ducking-volume {
  padding: 4px 0 14px;
}

.voice-ducking-hint {
  font-size: 12px;
  color: var(--text-tertiary);
  margin-top: 4px;
  line-height: 1.4;
  font-weight: 400;
}

.voice-ducking-controls {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.voice-ducking-range {
  flex: 1 1 240px;
  min-width: 160px;
  accent-color: var(--color-primary);
  cursor: pointer;
}

.voice-ducking-unit {
  font-size: 13px;
  opacity: 0.7;
}

.voice-ducking-message {
  margin: 8px 0 0;
  font-size: 12px;

  &.tone-ok { color: var(--color-online); }
  &.tone-warn { color: #e26a6a; }
}

@media (max-width: 768px) {
  .profile-bot-header {
    padding: 14px 12px;
    font-size: 15px;
  }

  .profile-toggles {
    padding: 0 12px 6px;
  }

  .profile-toggle {
    gap: 12px;
    padding: 14px 0;
  }

  .profile-toggle-switch {
    width: 44px;
    height: 24px;

    &::before {
      width: 18px;
      height: 18px;
    }
    &:checked::before {
      transform: translateX(20px);
    }
  }

  .voice-ducking-controls {
    align-items: stretch;
    flex-direction: column;
    gap: 10px;
  }

  .voice-ducking-range {
    flex-basis: auto;
    width: 100%;
  }
}

// --- User Management ---
.user-list { display: flex; flex-direction: column; gap: 8px; }
.user-item {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px; background: var(--bg-secondary); border-radius: var(--radius-sm);
}
.user-info { display: flex; flex-direction: column; gap: 4px; }
.user-name { font-weight: 500; color: var(--text-primary); display: flex; align-items: center; gap: 8px; }
.user-self-badge {
  font-size: 11px; padding: 2px 6px; border-radius: 4px;
  background: var(--color-primary); color: var(--color-on-primary);
}
.user-created { font-size: 12px; color: var(--text-secondary); }
.user-actions { display: flex; gap: 8px; }
.user-add-form {
  display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap;
}
.user-add-form .input { flex: 1; min-width: 140px; }
.user-empty, .user-error { font-size: 12px; color: var(--text-secondary); padding: 8px 0; }
.user-error { color: #e26a6a; }
.apikey-hint { font-size: 12px; color: var(--text-secondary); margin: 0 0 10px; line-height: 1.6; }
.apikey-hint code { background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 4px; padding: 1px 4px; }
.apikey-meta { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--text-secondary); margin-top: 2px; }
.apikey-prefix { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.apikey-raw-row { display: flex; gap: 8px; align-items: center; }
.apikey-raw {
  flex: 1; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px; word-break: break-all; padding: 8px;
  background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 6px;
  user-select: all;
}
.apikey-copied { font-size: 12px; color: var(--color-primary); margin: 6px 0 0; }
.modal-hint { color: var(--text-secondary); font-size: 12px; margin: 0 0 8px; }
.form-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 8px; }

.audit-refresh-btn {
  margin-left: 10px;
  border: 0; background: transparent;
  color: var(--text-secondary); cursor: pointer;
  display: inline-flex; align-items: center;
  font-size: 16px;
  &:hover { color: var(--text-primary); }
  &:disabled { opacity: 0.5; cursor: progress; }
}
.spinning { animation: spin 1s linear infinite; }
@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

.audit-list {
  display: flex; flex-direction: column;
  border-radius: var(--radius-sm);
  background: var(--bg-secondary);
  max-height: 480px;
  overflow-y: auto;
}
.audit-row {
  display: grid;
  grid-template-columns: 170px 120px 1fr;
  gap: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-color);
  font-size: 13px;
  &:last-child { border-bottom: 0; }
}
.audit-time {
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
  font-size: 12px;
  white-space: nowrap;
}
.audit-actor {
  color: var(--text-primary);
  font-weight: 500;
}
.audit-action { color: var(--text-primary); }
.audit-action-ok      { color: var(--text-primary); }
.audit-action-warn    { color: #d3a44b; }
.audit-action-danger  { color: #e26a6a; }

@media (max-width: 640px) {
  .audit-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}

.user-role-badge {
  font-size: 11px; padding: 2px 6px; border-radius: 4px; margin-left: 6px;
  font-weight: 500;
}
.role-admin { background: rgba(99, 145, 226, 0.18); color: #6391e2; }
.role-member { background: rgba(150, 150, 150, 0.18); color: var(--text-secondary); }
.user-role-select { flex: 0 0 110px; }

.user-row-wrap { display: flex; flex-direction: column; gap: 0; }
.perm-admin-label { font-size: 12px; color: var(--text-secondary); align-self: center; }
.perm-editor {
  margin-top: -2px;
  padding: 12px;
  background: var(--bg-secondary);
  border-radius: var(--radius-sm);
  border-top: 1px solid var(--border-color);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.perm-group { display: flex; flex-direction: column; gap: 8px; }
.perm-group-title { font-size: 13px; font-weight: 500; color: var(--text-primary); }
.perm-checks { display: flex; flex-wrap: wrap; gap: 8px 16px; }
.perm-bots { padding-left: 16px; }
.perm-check {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 13px; color: var(--text-secondary); cursor: pointer;
}
.perm-check input { cursor: pointer; }

// --- Account section (own password change) ---
.account-info-card {
  display: flex; flex-direction: column; gap: 8px;
  padding: 12px; background: var(--bg-secondary); border-radius: var(--radius-sm);
  margin-bottom: 12px;
}
.account-row {
  display: flex; justify-content: space-between; align-items: center;
  font-size: 13px;
}
.account-label { color: var(--text-secondary); }
.account-value { color: var(--text-primary); font-weight: 500; }
.change-pw-form {
  display: flex; flex-direction: column; gap: 8px;
  max-width: 360px;
}
.change-pw-form .input { width: 100%; }
.change-pw-form button { align-self: flex-start; }
.user-success { color: #4caf7a; font-size: 13px; margin: 4px 0 0; }
</style>
