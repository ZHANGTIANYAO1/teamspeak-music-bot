import { isIPv6 } from "node:net";
import {
  ErrorCode,
  ServerError,
  escape as escapeTs3Wire,
  floodWaitMs,
} from "@honeybbq/teamspeak";
import { PlayMode } from "../audio/queue.js";
import type { Logger } from "../logger.js";
import { APP_VERSION } from "../version.js";
import type { PluginCommandTarget, TS3PluginCommand } from "./client.js";

export const OPEN_PROTOCOL_VERSION = 1;
export const IDENTITY_PLUGIN = "tsclient:identity";
export const COMMANDS_PLUGIN = "tsclient:commands";
export const PANEL_PLUGIN = "tsclient:panel";
export const MAX_PAYLOAD_BYTES = 1024;
/** Worst-case `" return_code=-2147483648"` suffix appended by TeamSpeak command execution. */
export const MAX_RETURN_CODE_SUFFIX_BYTES = 24;
const WORST_CASE_TARGET_ID = -2147483648;

export const APP_NAME = "TSMusicBot";
export const CAP_CHAT_SLASH_COMMANDS = "chat:slash_commands";
export const CAP_UI_WEB_PANEL = "ui:web_panel";
export const BOT_CAPABILITIES = [CAP_CHAT_SLASH_COMMANDS] as const;

export const ANNOUNCE_DEBOUNCE_MS = 2_000;
export const ANNOUNCE_RETRY_DELAY_MS = 500;

export const IDENTITY_ANNOUNCE_COOLDOWN_MS = 10_000;
export const IDENTITY_QUERY_COOLDOWN_MS = 5_000;
export const COMMANDS_LIST_REQ_COOLDOWN_MS = 5_000;
export const PANEL_GET_REQ_COOLDOWN_MS = 5_000;

export const ACK_GLOBAL_BURST = 4;
export const ACK_GLOBAL_RATE_PER_SEC = 2;
const DEFAULT_FLOOD_BACKOFF_MS = 2_000;
const MAX_FLOOD_BACKOFF_MS = 10_000;

export const MAX_COMMANDS = 16;
export const MAX_CMD_PREFIX_CHARS = 8;
export const MAX_CMD_NAME_CHARS = 24;
export const MAX_CMD_ARGS_CHARS = 32;
export const MAX_CMD_DESC_CHARS = 64;
export const MAX_APP_META_CHARS = 32;
export const MAX_PANEL_URL_CHARS = 512;
export const MAX_PANEL_TITLE_CHARS = 32;
const MAX_COOLDOWN_ENTRIES = 1024;

export interface OpenProtocolCommandSpec {
  name: string;
  args?: string;
  desc: string;
}

export interface OpenProtocolWebPanelSpec {
  url: string;
  title?: string;
}

export interface OpenProtocolIdentityPayload {
  v: 1;
  action: "announce" | "announce_ack";
  client_type: "bot";
  app_name: string;
  app_version: string;
  capabilities?: string[];
}

export interface OpenProtocolCommandsListAckPayload {
  v: 1;
  action: "list_ack";
  command_prefix: string;
  commands: OpenProtocolCommandSpec[];
}

export interface OpenProtocolWebPanelAckPayload {
  v: 1;
  action: "get_ack";
  url: string;
  title?: string;
}

export interface OpenProtocolRuntimeConfig {
  locale: "zh" | "en";
  commandPrefix: string;
  webPanel?: OpenProtocolWebPanelSpec | null;
}

export interface OpenProtocolTransport {
  getClientId(): number;
  sendPluginCommand(
    name: string,
    data: string,
    target?: PluginCommandTarget | number,
  ): Promise<void>;
}

interface CommandCatalogEntry {
  name: string;
  args?: string;
  descZh: string;
  descEn: string;
}

const CORE_COMMAND_CATALOG: readonly CommandCatalogEntry[] = [
  { name: "play", args: "<歌曲>", descZh: "点歌并立即播放", descEn: "Play song" },
  { name: "add", args: "<歌曲>", descZh: "添加到队列", descEn: "Add to queue" },
  { name: "search", args: "<关键词>", descZh: "搜索歌曲", descEn: "Search songs" },
  { name: "pause", descZh: "暂停播放", descEn: "Pause playback" },
  { name: "resume", descZh: "恢复播放", descEn: "Resume playback" },
  { name: "next", descZh: "下一首", descEn: "Next track" },
  { name: "prev", descZh: "上一首", descEn: "Previous track" },
  { name: "stop", descZh: "停止并清空队列", descEn: "Stop & clear" },
  { name: "now", descZh: "当前播放", descEn: "Current track" },
  { name: "queue", descZh: "查看队列", descEn: "Show queue" },
  { name: "vol", args: "<0-100>", descZh: "调节音量", descEn: "Set volume" },
  { name: "mode", args: `<${Object.values(PlayMode).join("|")}>`, descZh: "切换播放模式", descEn: "Set play mode" },
  { name: "clear", descZh: "清空队列", descEn: "Clear queue" },
  { name: "remove", args: "<序号>", descZh: "移除指定曲目", descEn: "Remove track" },
  { name: "playlist", args: "<歌单>", descZh: "导入歌单", descEn: "Load playlist" },
  { name: "help", descZh: "命令帮助", descEn: "Command help" },
];

const CORE_COMMAND_ARGS_EN: Readonly<Record<string, string>> = {
  play: "<query>",
  add: "<query>",
  search: "<keyword>",
  vol: "<0-100>",
  remove: "<index>",
  playlist: "<id|url>",
};

function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F-\u009F]/g, "");
}

function truncateChars(value: string, maxChars: number): string {
  const sanitized = stripControlChars(value);
  const chars = Array.from(sanitized);
  if (chars.length <= maxChars) return sanitized;
  return chars.slice(0, maxChars).join("");
}

function isDiscoverablePrefix(prefix: string): boolean {
  return typeof prefix === "string"
    && prefix.length > 0
    && prefix.trim() === prefix
    && truncateChars(prefix, MAX_CMD_PREFIX_CHARS) === prefix;
}

/**
 * Exact UTF-8 byte length of the TS3-escaped `plugincmd` wire line (excluding `return_code`).
 * Matches `tsclient-rs::open_protocol::wire_command_len`.
 */
export function wireCommandByteLen(
  plugin: string,
  data: string,
  target: "channel" | "server" | "client",
  targetId?: number,
): number {
  const mode = target === "channel" ? 0 : target === "server" ? 1 : 2;
  const line = target === "client" && targetId !== undefined
    ? `plugincmd name=${escapeTs3Wire(plugin)} data=${escapeTs3Wire(data)} targetmode=${mode} target=${targetId}`
    : `plugincmd name=${escapeTs3Wire(plugin)} data=${escapeTs3Wire(data)} targetmode=${mode}`;
  return Buffer.byteLength(line, "utf8");
}

/**
 * Returns true only when both the raw UTF-8 JSON and the full TS3-escaped
 * `plugincmd` wire line (including the worst-case 24-byte `return_code` suffix)
 * fit strictly under `MAX_PAYLOAD_BYTES` (1024).
 */
export function fitsWireBudget(
  plugin: string,
  data: string,
  target: "channel" | "server" | "client",
  targetId?: number,
): boolean {
  return (
    Buffer.byteLength(data, "utf8") < MAX_PAYLOAD_BYTES &&
    wireCommandByteLen(plugin, data, target, targetId) + MAX_RETURN_CODE_SUFFIX_BYTES <
      MAX_PAYLOAD_BYTES
  );
}

function isValidPort(rawPort: string): boolean {
  if (!/^[0-9]+$/.test(rawPort)) return false;
  const port = Number(rawPort);
  return Number.isInteger(port) && port >= 0 && port <= 65535;
}

/**
 * Validates and normalizes an OpenProtocol web panel URL without ever truncating it.
 * Mirrors `tsclient-rs::open_protocol::sanitize_panel_url`.
 */
export function sanitizePanelUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || Array.from(trimmed).length > MAX_PANEL_URL_CHARS) {
    return null;
  }
  if (/[\u0000-\u001F\u007F-\u009F\s]/.test(trimmed)) {
    return null;
  }

  let normalizedScheme: "http://" | "https://";
  let rest: string;
  if (/^https:\/\//i.test(trimmed)) {
    normalizedScheme = "https://";
    rest = trimmed.slice(8);
  } else if (/^http:\/\//i.test(trimmed)) {
    normalizedScheme = "http://";
    rest = trimmed.slice(7);
  } else {
    return null;
  }

  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  if (authority.length === 0 || authority.includes("@") || authority.includes("\\")) {
    return null;
  }

  if (authority.startsWith("[")) {
    const closeIdx = authority.indexOf("]");
    if (closeIdx <= 1) return null;
    const ipv6Literal = authority.slice(1, closeIdx);
    if (!isIPv6(ipv6Literal)) return null;
    const portSuffix = authority.slice(closeIdx + 1);
    if (portSuffix.length > 0) {
      if (!portSuffix.startsWith(":") || !isValidPort(portSuffix.slice(1))) {
        return null;
      }
    }
  } else {
    if (authority.includes("[") || authority.includes("]")) return null;
    const colonIdx = authority.lastIndexOf(":");
    if (colonIdx !== -1) {
      const host = authority.slice(0, colonIdx);
      const port = authority.slice(colonIdx + 1);
      if (host.length === 0 || !isValidPort(port)) return null;
    }
  }

  return `${normalizedScheme}${rest}`;
}

export function sanitizePanelTitle(raw?: string | null): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = truncateChars(raw, MAX_PANEL_TITLE_CHARS).trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

export function sanitizeWebPanel(
  panel?: OpenProtocolWebPanelSpec | null,
): OpenProtocolWebPanelSpec | null {
  if (!panel) return null;
  const url = sanitizePanelUrl(panel.url);
  if (!url) return null;
  const title = sanitizePanelTitle(panel.title);
  return title ? { url, title } : { url };
}

/**
 * Encodes a `tsclient:panel` `get_ack` payload that fits strictly inside the TS3 wire budget.
 * Drops `title` first on overflow; never truncates `url`.
 */
export function buildWebPanelAckJson(
  panel: OpenProtocolWebPanelSpec | null | undefined,
  targetId: number = WORST_CASE_TARGET_ID,
): string | null {
  const sanitized = sanitizeWebPanel(panel);
  if (!sanitized) return null;

  const payload: OpenProtocolWebPanelAckPayload = {
    v: OPEN_PROTOCOL_VERSION,
    action: "get_ack",
    url: sanitized.url,
  };
  if (sanitized.title) {
    payload.title = sanitized.title;
  }

  for (;;) {
    const json = JSON.stringify(payload);
    if (fitsWireBudget(PANEL_PLUGIN, json, "client", targetId)) {
      return json;
    }
    if (payload.title !== undefined) {
      delete payload.title;
      continue;
    }
    return null;
  }
}

/**
 * Validates that a web panel is both syntactically valid and sendable under the
 * worst-case TeamSpeak client ID wire budget, preventing unfulfillable `ui:web_panel` ads.
 */
export function sanitizeSendableWebPanel(
  panel?: OpenProtocolWebPanelSpec | null,
): OpenProtocolWebPanelSpec | null {
  const sanitized = sanitizeWebPanel(panel);
  if (!sanitized) return null;
  return buildWebPanelAckJson(sanitized, WORST_CASE_TARGET_ID) !== null ? sanitized : null;
}

/**
 * Validates and normalizes a WebUI origin URL (`http(s)://host[:port]`) for `config.publicUrl`.
 * Accepts optional trailing slashes and LAN/IPv6 origins, but rejects paths, queries, and hashes
 * so appending `/bot/<id>` never produces broken URLs.
 */
export function sanitizePublicBaseUrl(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const withoutTrailingSlash = raw.trim().replace(/\/+$/, "");
  const sanitized = sanitizePanelUrl(withoutTrailingSlash);
  if (!sanitized) return null;
  const rest = sanitized.startsWith("https://") ? sanitized.slice(8) : sanitized.slice(7);
  if (/[/?#]/.test(rest)) return null;
  return sanitized;
}

/**
 * Derives a per-bot dedicated WebUI panel spec from `config.publicUrl`, `botId`, and `title`.
 * Returns `null` when `publicUrl` is unset, not a valid origin, or exceeds the worst-case wire budget.
 */
export function buildBotWebPanelSpec(
  publicUrl: string | undefined,
  botId: string,
  title?: string,
): OpenProtocolWebPanelSpec | null {
  if (!publicUrl || !botId) return null;
  const base = sanitizePublicBaseUrl(publicUrl);
  if (!base) return null;
  return sanitizeSendableWebPanel({
    url: `${base}/bot/${encodeURIComponent(botId)}`,
    title: title || APP_NAME,
  });
}

export function buildIdentityPayloadJson(
  action: "announce" | "announce_ack",
  appVersion: string = APP_VERSION,
  commandPrefix = "!",
  webPanel?: OpenProtocolWebPanelSpec | null,
  targetId?: number,
): string | null {
  const capabilities: string[] = [];
  if (isDiscoverablePrefix(commandPrefix)) {
    capabilities.push(CAP_CHAT_SLASH_COMMANDS);
  }
  if (sanitizeSendableWebPanel(webPanel) !== null) {
    capabilities.push(CAP_UI_WEB_PANEL);
  }

  const payload: OpenProtocolIdentityPayload = {
    v: OPEN_PROTOCOL_VERSION,
    action,
    client_type: "bot",
    app_name: truncateChars(APP_NAME, MAX_APP_META_CHARS),
    app_version: truncateChars(appVersion, MAX_APP_META_CHARS),
  };
  if (capabilities.length > 0) {
    payload.capabilities = capabilities;
  }

  const target = action === "announce" ? "channel" : "client";
  const resolvedTargetId = action === "announce" ? undefined : (targetId ?? WORST_CASE_TARGET_ID);
  const json = JSON.stringify(payload);
  return fitsWireBudget(IDENTITY_PLUGIN, json, target, resolvedTargetId) ? json : null;
}

export function buildOpenProtocolCommands(locale: "zh" | "en"): OpenProtocolCommandSpec[] {
  return CORE_COMMAND_CATALOG.slice(0, MAX_COMMANDS).map((entry) => {
    const rawArgs = locale === "zh" ? entry.args : (CORE_COMMAND_ARGS_EN[entry.name] ?? entry.args);
    const rawDesc = locale === "zh" ? entry.descZh : entry.descEn;
    const spec: OpenProtocolCommandSpec = {
      name: truncateChars(entry.name, MAX_CMD_NAME_CHARS),
      desc: truncateChars(rawDesc, MAX_CMD_DESC_CHARS),
    };
    if (rawArgs) {
      spec.args = truncateChars(rawArgs, MAX_CMD_ARGS_CHARS);
    }
    return spec;
  });
}

export function buildCommandsListAckJson(
  locale: "zh" | "en",
  commandPrefix: string,
  targetId: number = WORST_CASE_TARGET_ID,
): string | null {
  if (!isDiscoverablePrefix(commandPrefix)) return null;

  const commands = buildOpenProtocolCommands(locale);
  for (;;) {
    const payload: OpenProtocolCommandsListAckPayload = {
      v: OPEN_PROTOCOL_VERSION,
      action: "list_ack",
      command_prefix: commandPrefix,
      commands,
    };
    const json = JSON.stringify(payload);
    if (fitsWireBudget(COMMANDS_PLUGIN, json, "client", targetId)) {
      return json;
    }
    if (commands.length === 0) {
      return null;
    }
    commands.pop();
  }
}

export function isFloodError(err: unknown): boolean {
  if (err instanceof ServerError && err.code === ErrorCode.ClientIsFlooding) {
    return true;
  }
  if (floodWaitMs(err) !== undefined) {
    return true;
  }
  if (typeof err === "object" && err !== null && "code" in err) {
    return Number((err as { code?: unknown }).code) === ErrorCode.ClientIsFlooding;
  }
  return false;
}

interface CooldownEntry {
  atMs: number;
  cooldownMs: number;
}

class AckRateLimiter {
  private readonly lastSent = new Map<string, CooldownEntry>();
  private tokens = ACK_GLOBAL_BURST;
  private lastRefillMs: number | null = null;
  private floodBlockedUntilMs = 0;

  private refill(nowMs: number): void {
    if (this.lastRefillMs === null) {
      this.lastRefillMs = nowMs;
      return;
    }
    const elapsedMs = Math.max(0, nowMs - this.lastRefillMs);
    this.tokens = Math.min(
      ACK_GLOBAL_BURST,
      this.tokens + (elapsedMs / 1000) * ACK_GLOBAL_RATE_PER_SEC,
    );
    this.lastRefillMs = nowMs;
  }

  private prune(nowMs: number): void {
    for (const [key, entry] of this.lastSent) {
      if (nowMs - entry.atMs >= entry.cooldownMs) {
        this.lastSent.delete(key);
      }
    }
    while (this.lastSent.size >= MAX_COOLDOWN_ENTRIES) {
      const oldestKey = this.lastSent.keys().next().value;
      if (oldestKey === undefined) break;
      this.lastSent.delete(oldestKey);
    }
  }

  tryAcquire(peerKey: string, actionKey: string, cooldownMs: number, nowMs: number): boolean {
    if (nowMs < this.floodBlockedUntilMs) {
      return false;
    }
    this.prune(nowMs);
    const key = `${peerKey}:${actionKey}`;
    const prev = this.lastSent.get(key);
    if (prev !== undefined && nowMs - prev.atMs < cooldownMs) {
      return false;
    }

    this.refill(nowMs);
    if (this.tokens < 1) {
      return false;
    }

    this.tokens -= 1;
    this.lastSent.delete(key);
    this.lastSent.set(key, { atMs: nowMs, cooldownMs });
    return true;
  }

  noteFlood(nowMs: number, waitMs?: number): void {
    const rawDelay = waitMs !== undefined && waitMs > 0 ? waitMs : DEFAULT_FLOOD_BACKOFF_MS;
    const bounded = Math.min(rawDelay, MAX_FLOOD_BACKOFF_MS);
    this.floodBlockedUntilMs = Math.max(this.floodBlockedUntilMs, nowMs + bounded);
  }

  clear(): void {
    this.lastSent.clear();
    this.tokens = ACK_GLOBAL_BURST;
    this.lastRefillMs = null;
    this.floodBlockedUntilMs = 0;
  }
}

export interface OpenProtocolManagerOptions {
  transport: OpenProtocolTransport;
  getConfig: () => OpenProtocolRuntimeConfig;
  logger: Logger;
  now?: () => number;
}

export class OpenProtocolManager {
  private readonly transport: OpenProtocolTransport;
  private readonly getConfig: () => OpenProtocolRuntimeConfig;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly rateLimiter = new AckRateLimiter();

  private generation = 0;
  private announceSeq = 0;
  private lastSuccessSeq = 0;
  private lastAnnounceAttemptMs: number | null = null;
  private trailingAnnounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAnnounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: OpenProtocolManagerOptions) {
    this.transport = options.transport;
    this.getConfig = options.getConfig;
    this.logger = options.logger;
    this.now = options.now ?? (() => Date.now());
  }

  /** Reset timers and rate-limit state on disconnect or teardown. */
  reset(): void {
    this.generation += 1;
    this.announceSeq = 0;
    this.lastSuccessSeq = 0;
    this.lastAnnounceAttemptMs = null;
    this.clearTimers();
    this.rateLimiter.clear();
  }

  /** Schedule or send a debounced channel broadcast announcing this bot's identity. */
  scheduleAnnounce(): void {
    const clientId = this.transport.getClientId();
    if (clientId <= 0) return;

    const nowMs = this.now();
    if (
      this.lastAnnounceAttemptMs !== null &&
      nowMs - this.lastAnnounceAttemptMs < ANNOUNCE_DEBOUNCE_MS
    ) {
      if (!this.trailingAnnounceTimer) {
        const delayMs = Math.max(
          0,
          ANNOUNCE_DEBOUNCE_MS - (nowMs - this.lastAnnounceAttemptMs),
        );
        const gen = this.generation;
        this.trailingAnnounceTimer = setTimeout(() => {
          this.trailingAnnounceTimer = null;
          if (gen !== this.generation) return;
          this.dispatchAnnounce(gen);
        }, delayMs);
        this.trailingAnnounceTimer.unref?.();
      }
      return;
    }

    this.clearTimers();
    this.dispatchAnnounce(this.generation);
  }

  /** Handle an incoming TeamSpeak plugin command. */
  async handlePluginCommand(cmd: TS3PluginCommand): Promise<void> {
    if (
      cmd.name !== IDENTITY_PLUGIN &&
      cmd.name !== COMMANDS_PLUGIN &&
      cmd.name !== PANEL_PLUGIN
    ) {
      return;
    }

    const selfClientId = this.transport.getClientId();
    if (
      selfClientId <= 0 ||
      !Number.isInteger(cmd.invokerId) ||
      cmd.invokerId <= 0 ||
      cmd.invokerId === selfClientId ||
      Buffer.byteLength(cmd.data, "utf8") >= MAX_PAYLOAD_BYTES
    ) {
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      const value = JSON.parse(cmd.data) as unknown;
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return;
      }
      parsed = value as Record<string, unknown>;
    } catch {
      this.logger.debug(
        { name: cmd.name, invokerId: cmd.invokerId },
        "Ignoring malformed OpenProtocol JSON payload",
      );
      return;
    }

    if (parsed.v !== OPEN_PROTOCOL_VERSION || typeof parsed.action !== "string") {
      return;
    }

    const trimmedUid = cmd.invokerUid.trim();
    const peerKey = trimmedUid.length > 0 ? trimmedUid : `clid:${cmd.invokerId}`;

    if (cmd.name === IDENTITY_PLUGIN) {
      await this.handleIdentityAction(parsed, peerKey, cmd.invokerId);
      return;
    }

    if (cmd.name === COMMANDS_PLUGIN) {
      await this.handleCommandsAction(parsed.action, peerKey, cmd.invokerId);
      return;
    }

    if (cmd.name === PANEL_PLUGIN) {
      await this.handlePanelAction(parsed.action, peerKey, cmd.invokerId);
    }
  }

  private async handleIdentityAction(
    parsed: Record<string, unknown>,
    peerKey: string,
    invokerId: number,
  ): Promise<void> {
    const action = parsed.action;
    let cooldownMs: number;
    if (action === "announce") {
      if (parsed.noreply === true) return;
      cooldownMs = IDENTITY_ANNOUNCE_COOLDOWN_MS;
    } else if (action === "query") {
      cooldownMs = IDENTITY_QUERY_COOLDOWN_MS;
    } else {
      return;
    }

    const { commandPrefix, webPanel } = this.getConfig();
    const payload = buildIdentityPayloadJson(
      "announce_ack",
      APP_VERSION,
      commandPrefix,
      webPanel,
      invokerId,
    );
    if (payload === null) return;

    if (
      !this.rateLimiter.tryAcquire(
        peerKey,
        `${IDENTITY_PLUGIN}:${action}`,
        cooldownMs,
        this.now(),
      )
    ) {
      return;
    }

    await this.sendAck(IDENTITY_PLUGIN, payload, invokerId);
  }

  private async handleCommandsAction(
    action: string,
    peerKey: string,
    invokerId: number,
  ): Promise<void> {
    if (action !== "list_req") return;

    const { locale, commandPrefix } = this.getConfig();
    const payload = buildCommandsListAckJson(locale, commandPrefix, invokerId);
    if (payload === null) return;

    if (
      !this.rateLimiter.tryAcquire(
        peerKey,
        `${COMMANDS_PLUGIN}:list_req`,
        COMMANDS_LIST_REQ_COOLDOWN_MS,
        this.now(),
      )
    ) {
      return;
    }

    await this.sendAck(COMMANDS_PLUGIN, payload, invokerId);
  }

  private async handlePanelAction(
    action: string,
    peerKey: string,
    invokerId: number,
  ): Promise<void> {
    if (action !== "get_req") return;

    const { webPanel } = this.getConfig();
    const payload = buildWebPanelAckJson(webPanel, invokerId);
    if (payload === null) return;

    if (
      !this.rateLimiter.tryAcquire(
        peerKey,
        `${PANEL_PLUGIN}:get_req`,
        PANEL_GET_REQ_COOLDOWN_MS,
        this.now(),
      )
    ) {
      return;
    }

    await this.sendAck(PANEL_PLUGIN, payload, invokerId);
  }

  private async sendAck(
    pluginName: string,
    payload: string,
    invokerId: number,
  ): Promise<void> {
    if (!fitsWireBudget(pluginName, payload, "client", invokerId)) {
      this.logger.debug({ pluginName }, "OpenProtocol payload exceeded wire budget");
      return;
    }

    const gen = this.generation;
    try {
      await this.transport.sendPluginCommand(pluginName, payload, invokerId);
    } catch (err) {
      if (gen === this.generation && isFloodError(err)) {
        this.rateLimiter.noteFlood(this.now(), floodWaitMs(err));
      }
      this.logger.debug(
        { err, pluginName, invokerId },
        "Failed to send OpenProtocol response",
      );
    }
  }

  private dispatchAnnounce(expectedGen: number): void {
    if (expectedGen !== this.generation || this.transport.getClientId() <= 0) {
      return;
    }

    const { commandPrefix, webPanel } = this.getConfig();
    const payload = buildIdentityPayloadJson(
      "announce",
      APP_VERSION,
      commandPrefix,
      webPanel,
    );
    if (payload === null) {
      this.logger.debug("OpenProtocol announce payload exceeded wire budget");
      return;
    }

    const attemptAt = this.now();
    this.lastAnnounceAttemptMs = attemptAt;
    const seq = ++this.announceSeq;

    this.transport
      .sendPluginCommand(IDENTITY_PLUGIN, payload, "channel")
      .then(() => {
        if (expectedGen !== this.generation) return;
        this.lastSuccessSeq = Math.max(this.lastSuccessSeq, seq);
      })
      .catch((err: unknown) => {
        if (expectedGen !== this.generation) return;
        if (this.lastAnnounceAttemptMs === attemptAt) {
          this.lastAnnounceAttemptMs = null;
        }
        const flood = isFloodError(err);
        if (flood) {
          this.rateLimiter.noteFlood(this.now(), floodWaitMs(err));
        }
        this.logger.debug({ err, flood }, "OpenProtocol announce broadcast failed");
        if (!flood) {
          this.scheduleAnnounceRetry(expectedGen, seq);
        }
      });
  }

  private scheduleAnnounceRetry(expectedGen: number, failedSeq: number): void {
    if (this.retryAnnounceTimer) {
      clearTimeout(this.retryAnnounceTimer);
      this.retryAnnounceTimer = null;
    }

    this.retryAnnounceTimer = setTimeout(() => {
      this.retryAnnounceTimer = null;
      if (
        expectedGen !== this.generation ||
        this.lastSuccessSeq >= failedSeq ||
        this.transport.getClientId() <= 0
      ) {
        return;
      }
      const { commandPrefix, webPanel } = this.getConfig();
      const payload = buildIdentityPayloadJson(
        "announce",
        APP_VERSION,
        commandPrefix,
        webPanel,
      );
      if (payload === null) {
        this.logger.debug("OpenProtocol announce retry payload exceeded wire budget");
        return;
      }
      const attemptAt = this.now();
      this.lastAnnounceAttemptMs = attemptAt;
      const retrySeq = ++this.announceSeq;
      this.transport
        .sendPluginCommand(IDENTITY_PLUGIN, payload, "channel")
        .then(() => {
          if (expectedGen !== this.generation) return;
          this.lastSuccessSeq = Math.max(this.lastSuccessSeq, retrySeq);
        })
        .catch((err: unknown) => {
          if (expectedGen !== this.generation) return;
          if (this.lastAnnounceAttemptMs === attemptAt) {
            this.lastAnnounceAttemptMs = null;
          }
          if (isFloodError(err)) {
            this.rateLimiter.noteFlood(this.now(), floodWaitMs(err));
          }
          this.logger.debug({ err }, "OpenProtocol announce retry failed");
        });
    }, ANNOUNCE_RETRY_DELAY_MS);
    this.retryAnnounceTimer.unref?.();
  }

  private clearTimers(): void {
    if (this.trailingAnnounceTimer) {
      clearTimeout(this.trailingAnnounceTimer);
      this.trailingAnnounceTimer = null;
    }
    if (this.retryAnnounceTimer) {
      clearTimeout(this.retryAnnounceTimer);
      this.retryAnnounceTimer = null;
    }
  }
}
