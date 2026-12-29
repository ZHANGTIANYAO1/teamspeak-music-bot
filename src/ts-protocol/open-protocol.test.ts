import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";
import { ErrorCode, ServerError } from "@honeybbq/teamspeak";
import { APP_VERSION } from "../version.js";
import {
  ACK_GLOBAL_BURST,
  ANNOUNCE_DEBOUNCE_MS,
  ANNOUNCE_RETRY_DELAY_MS,
  APP_NAME,
  BOT_CAPABILITIES,
  CAP_CHAT_SLASH_COMMANDS,
  CAP_UI_WEB_PANEL,
  COMMANDS_LIST_REQ_COOLDOWN_MS,
  COMMANDS_PLUGIN,
  IDENTITY_ANNOUNCE_COOLDOWN_MS,
  IDENTITY_PLUGIN,
  IDENTITY_QUERY_COOLDOWN_MS,
  MAX_CMD_ARGS_CHARS,
  MAX_CMD_DESC_CHARS,
  MAX_CMD_NAME_CHARS,
  MAX_COMMANDS,
  MAX_PANEL_TITLE_CHARS,
  MAX_PANEL_URL_CHARS,
  MAX_PAYLOAD_BYTES,
  OPEN_PROTOCOL_VERSION,
  OpenProtocolManager,
  PANEL_GET_REQ_COOLDOWN_MS,
  PANEL_PLUGIN,
  buildBotWebPanelSpec,
  buildCommandsListAckJson,
  buildIdentityPayloadJson,
  buildOpenProtocolCommands,
  buildWebPanelAckJson,
  fitsWireBudget,
  sanitizePanelTitle,
  sanitizePanelUrl,
  sanitizePublicBaseUrl,
  sanitizeSendableWebPanel,
  type OpenProtocolRuntimeConfig,
  type OpenProtocolTransport,
} from "./open-protocol.js";
import type { TS3PluginCommand } from "./client.js";

function makeCmd(overrides: Partial<TS3PluginCommand> = {}): TS3PluginCommand {
  return {
    name: IDENTITY_PLUGIN,
    data: JSON.stringify({ v: 1, action: "announce" }),
    invokerId: 7,
    invokerName: "Alice",
    invokerUid: "uid-alice",
    ...overrides,
  };
}

describe("OpenProtocol payload builders", () => {
  it("builds valid v1 identity payloads fitting TS3 wire budget and advertises ui:web_panel when valid", () => {
    const raw = buildIdentityPayloadJson("announce");
    if (raw === null) throw new Error("Expected identity payload");
    expect(fitsWireBudget(IDENTITY_PLUGIN, raw, "channel")).toBe(true);
    expect(JSON.parse(raw)).toEqual({
      v: OPEN_PROTOCOL_VERSION,
      action: "announce",
      client_type: "bot",
      app_name: APP_NAME,
      app_version: APP_VERSION,
      capabilities: [...BOT_CAPABILITIES],
    });

    const withPanel = buildIdentityPayloadJson("announce_ack", APP_VERSION, "!", {
      url: "https://music.example.com/bot/default",
      title: "Main Bot",
    }, 7);
    if (withPanel === null) throw new Error("Expected identity ack with panel");
    expect(fitsWireBudget(IDENTITY_PLUGIN, withPanel, "client", 7)).toBe(true);
    expect(JSON.parse(withPanel)).toEqual({
      v: OPEN_PROTOCOL_VERSION,
      action: "announce_ack",
      client_type: "bot",
      app_name: APP_NAME,
      app_version: APP_VERSION,
      capabilities: [CAP_CHAT_SLASH_COMMANDS, CAP_UI_WEB_PANEL],
    });

    // Invalid or unsendable panel URL must NOT inject ui:web_panel capability.
    const withBadPanel = buildIdentityPayloadJson("announce", APP_VERSION, "!", {
      url: "javascript:alert(1)",
      title: "Bad",
    });
    if (withBadPanel === null) throw new Error("Expected identity payload");
    expect(JSON.parse(withBadPanel).capabilities).toEqual([CAP_CHAT_SLASH_COMMANDS]);

    // Empty capabilities field is omitted per OpenProtocol v1 wire contract.
    const noCaps = buildIdentityPayloadJson("announce", APP_VERSION, "musicbot!!", null);
    if (noCaps === null) throw new Error("Expected identity payload");
    expect(JSON.parse(noCaps).capabilities).toBeUndefined();
  });

  it("advertises only playback mode values supported by the bot", () => {
    for (const locale of ["zh", "en"] as const) {
      expect(buildOpenProtocolCommands(locale).find(({ name }) => name === "mode")?.args)
        .toBe("<seq|loop|random|rloop>");
    }
  });

  it("builds localized command lists adhering to field caps and full TS3 escaped wire budget", () => {
    for (const locale of ["zh", "en"] as const) {
      const cmds = buildOpenProtocolCommands(locale);
      expect(cmds.length).toBeGreaterThan(0);
      expect(cmds.length).toBeLessThanOrEqual(MAX_COMMANDS);

      for (const cmd of cmds) {
        expect(Array.from(cmd.name).length).toBeLessThanOrEqual(MAX_CMD_NAME_CHARS);
        expect(Array.from(cmd.desc).length).toBeLessThanOrEqual(MAX_CMD_DESC_CHARS);
        if (cmd.args !== undefined) {
          expect(Array.from(cmd.args).length).toBeLessThanOrEqual(MAX_CMD_ARGS_CHARS);
        }
      }

      const raw = buildCommandsListAckJson(locale, "!", 11);
      if (raw === null) throw new Error("Expected a command list for a valid prefix");
      expect(fitsWireBudget(COMMANDS_PLUGIN, raw, "client", 11)).toBe(true);
      const parsed = JSON.parse(raw) as {
        v: number;
        action: string;
        command_prefix: string;
        commands: unknown[];
      };
      expect(parsed.v).toBe(OPEN_PROTOCOL_VERSION);
      expect(parsed.action).toBe("list_ack");
      expect(parsed.command_prefix).toBe("!");
      expect(parsed.commands.length).toBeGreaterThan(0);
      expect(parsed.commands.length).toBeLessThanOrEqual(cmds.length);
    }
  });

  it("validates panel URLs strictly without truncation and respects wire budget", () => {
    expect(sanitizePanelUrl("HTTPS://Music.Example.com/bot/1?tab=queue"))
      .toBe("https://Music.Example.com/bot/1?tab=queue");
    expect(sanitizePanelUrl("http://192.168.1.5:3000/bot/main"))
      .toBe("http://192.168.1.5:3000/bot/main");
    expect(sanitizePanelUrl("http://[::1]:3000/bot/main"))
      .toBe("http://[::1]:3000/bot/main");

    for (const invalid of [
      "",
      "   ",
      " https://panel.example.com/bot/1",
      "https://panel.example.com/bot/1 ",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://user:pass@panel.example.com/bot/1",
      "https://panel.example.com/a b",
      "https://panel.example.com/a\nb",
      "https://panel.example.com\\evil",
      "https://",
      "https://:3000",
      "https://panel.example.com:99999",
      "https://panel.example.com:80:90/bot/1",
      "http://::1",
      "http://2001:db8::1",
      "http://[fe80::1%eth0]:3000/bot/1",
      "https://[not-ipv6]:3000",
      "https://bad\"host/bot/1",
      "https://bad<host>/bot/1",
      `https://example.com/${"a".repeat(MAX_PANEL_URL_CHARS)}`,
    ]) {
      expect(sanitizePanelUrl(invalid), invalid).toBeNull();
    }

    expect(fitsWireBudget(PANEL_PLUGIN, "{}", "client")).toBe(false);

    expect(sanitizePanelTitle("  \u0007My Music Bot  ")).toBe("My Music Bot");
    expect(sanitizePanelTitle("   ")).toBeUndefined();
    expect(sanitizePanelTitle(`   ${"A".repeat(30)}`)).toBe("A".repeat(30));
    expect(sanitizePanelTitle(`${" ".repeat(35)}Bot`)).toBe("Bot");
    expect(Array.from(sanitizePanelTitle("A".repeat(50)) ?? "").length)
      .toBe(MAX_PANEL_TITLE_CHARS);

    // Near wire-budget limit: drops title first, keeps URL intact.
    const tightUrl = `https://example.com/${"/".repeat(435)}`;
    const ackWithoutTitle = buildWebPanelAckJson({ url: tightUrl, title: "Long Panel Title Here" }, 99);
    expect(ackWithoutTitle).not.toBeNull();
    expect(fitsWireBudget(PANEL_PLUGIN, ackWithoutTitle!, "client", 99)).toBe(true);
    const parsed = JSON.parse(ackWithoutTitle!) as { url: string; title?: string };
    expect(parsed.url).toBe(tightUrl);
    expect(parsed.title).toBeUndefined();

    // Over wire budget even without title: rejected cleanly, never truncated.
    const overWireUrl = `https://example.com/${"/".repeat(450)}`;
    expect(sanitizePanelUrl(overWireUrl)).toBe(overWireUrl);
    expect(buildWebPanelAckJson({ url: overWireUrl, title: "Bot" }, 99)).toBeNull();
    expect(sanitizeSendableWebPanel({ url: overWireUrl, title: "Bot" })).toBeNull();
  });

  it("derives per-bot dedicated panel spec from origin-only publicUrl and rejects paths/queries/hashes", () => {
    expect(buildBotWebPanelSpec("", "bot-1", "Main Bot")).toBeNull();
    expect(buildBotWebPanelSpec("   ", "bot-1", "Main Bot")).toBeNull();
    expect(buildBotWebPanelSpec("https://music.example.com///", "bot 1", "My Bot")).toEqual({
      url: "https://music.example.com/bot/bot%201",
      title: "My Bot",
    });
    expect(buildBotWebPanelSpec("http://192.168.1.10:3000/", "bot-1", "LAN Bot")).toEqual({
      url: "http://192.168.1.10:3000/bot/bot-1",
      title: "LAN Bot",
    });
    expect(sanitizePublicBaseUrl("http://[::1]:3000/")).toBe("http://[::1]:3000");

    for (const nonOrigin of [
      "https://music.example.com /",
      "https://music.example.com\t/",
      "http://::1",
      "http://192.168.1.10:3000:3000",
      "http://[fe80::1%eth0]:3000",
      "https://music.example.com/?bot=1",
      "https://music.example.com/settings?bot=1",
      "https://music.example.com/bot/bot-1",
      "https://music.example.com/#top",
      "https://music.example.com/subpath",
    ]) {
      expect(sanitizePublicBaseUrl(nonOrigin), nonOrigin).toBeNull();
      expect(buildBotWebPanelSpec(nonOrigin, "bot-1", "My Bot"), nonOrigin).toBeNull();
    }
  });
});

describe("OpenProtocolManager", () => {
  let nowMs: number;
  let clientId: number;
  let config: OpenProtocolRuntimeConfig;
  let sendPluginCommand: ReturnType<typeof vi.fn>;
  let manager: OpenProtocolManager;

  beforeEach(() => {
    vi.useFakeTimers();
    nowMs = 100_000;
    clientId = 42;
    config = {
      locale: "zh",
      commandPrefix: "!",
      webPanel: { url: "https://music.example.com/bot/main", title: "Main Bot" },
    };
    sendPluginCommand = vi.fn(async () => {});
    const transport: OpenProtocolTransport = {
      getClientId: () => clientId,
      sendPluginCommand: sendPluginCommand as OpenProtocolTransport["sendPluginCommand"],
    };
    manager = new OpenProtocolManager({
      transport,
      getConfig: () => config,
      logger: pino({ level: "silent" }),
      now: () => nowMs,
    });
  });

  afterEach(() => {
    manager.reset();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("ignores unrelated plugins, self-sent commands, invalid invokerIds, malformed JSON, and non-v1 versions", async () => {
    await manager.handlePluginCommand(makeCmd({ name: "other:plugin" }));
    await manager.handlePluginCommand(makeCmd({ invokerId: 42 }));
    await manager.handlePluginCommand(makeCmd({ invokerId: 0 }));
    await manager.handlePluginCommand(makeCmd({ invokerId: 1.5 }));
    await manager.handlePluginCommand(makeCmd({ data: "{not-json" }));
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 2, action: "query" }) }));
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 1, action: "announce_ack" }) }));
    await manager.handlePluginCommand(
      makeCmd({ name: COMMANDS_PLUGIN, data: JSON.stringify({ v: 1, action: "list_ack" }) }),
    );
    await manager.handlePluginCommand(
      makeCmd({ name: PANEL_PLUGIN, data: JSON.stringify({ v: 1, action: "get_ack" }) }),
    );
    expect(sendPluginCommand).not.toHaveBeenCalled();
  });

  it("respects noreply on announce while still replying to query", async () => {
    await manager.handlePluginCommand(
      makeCmd({ data: JSON.stringify({ v: 1, action: "announce", noreply: true }) }),
    );
    expect(sendPluginCommand).not.toHaveBeenCalled();

    // query ignores noreply and always replies subject to cooldown
    await manager.handlePluginCommand(
      makeCmd({ data: JSON.stringify({ v: 1, action: "query", noreply: true }) }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sendPluginCommand.mock.calls[0][1] as string).action).toBe("announce_ack");
  });

  it("replies with unicast announce_ack to announce and query, with separate cooldowns", async () => {
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 1, action: "announce" }) }));
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);
    expect(sendPluginCommand).toHaveBeenLastCalledWith(IDENTITY_PLUGIN, expect.any(String), 7);
    const ackPayload = JSON.parse(sendPluginCommand.mock.calls[0][1] as string);
    expect(ackPayload.action).toBe("announce_ack");
    expect(ackPayload.capabilities).toEqual([CAP_CHAT_SLASH_COMMANDS, CAP_UI_WEB_PANEL]);

    // Repeated announce within 10s cooldown is suppressed
    nowMs += 3_000;
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 1, action: "announce" }) }));
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);

    // query uses an independent 5s cooldown bucket, so it succeeds immediately
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 1, action: "query" }) }));
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);

    // Repeated query within 5s is suppressed, then allowed after 5s
    nowMs += IDENTITY_QUERY_COOLDOWN_MS - 1;
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 1, action: "query" }) }));
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);
    nowMs += 1;
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 1, action: "query" }) }));
    expect(sendPluginCommand).toHaveBeenCalledTimes(3);

    // announce still respects its 10s cooldown until elapsed
    nowMs += 1_000; // total 9_000ms since first announce
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 1, action: "announce" }) }));
    expect(sendPluginCommand).toHaveBeenCalledTimes(3);
    nowMs += IDENTITY_ANNOUNCE_COOLDOWN_MS;
    await manager.handlePluginCommand(makeCmd({ data: JSON.stringify({ v: 1, action: "announce" }) }));
    expect(sendPluginCommand).toHaveBeenCalledTimes(4);
  });

  it("replies with localized unicast list_ack on commands list_req using dynamic config", async () => {
    config = { locale: "en", commandPrefix: "?" };
    await manager.handlePluginCommand(
      makeCmd({
        name: COMMANDS_PLUGIN,
        data: JSON.stringify({ v: 1, action: "list_req" }),
        invokerId: 11,
        invokerUid: "",
      }),
    );

    expect(sendPluginCommand).toHaveBeenCalledTimes(1);
    expect(sendPluginCommand).toHaveBeenCalledWith(COMMANDS_PLUGIN, expect.any(String), 11);
    const payload = JSON.parse(sendPluginCommand.mock.calls[0][1] as string);
    expect(payload.v).toBe(1);
    expect(payload.action).toBe("list_ack");
    expect(payload.command_prefix).toBe("?");
    expect(payload.commands[0]).toEqual({ name: "play", args: "<query>", desc: "Play song" });

    // Cooldown falls back to clid:<invokerId> when invokerUid is empty
    nowMs += COMMANDS_LIST_REQ_COOLDOWN_MS - 10;
    await manager.handlePluginCommand(
      makeCmd({
        name: COMMANDS_PLUGIN,
        data: JSON.stringify({ v: 1, action: "list_req" }),
        invokerId: 11,
        invokerUid: "",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);
  });

  it("replies with unicast get_ack on tsclient:panel get_req with independent 5s cooldown and skips when unset", async () => {
    await manager.handlePluginCommand(
      makeCmd({
        name: PANEL_PLUGIN,
        data: JSON.stringify({ v: 1, action: "get_req" }),
        invokerId: 15,
        invokerUid: "uid-flspeak",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);
    expect(sendPluginCommand).toHaveBeenLastCalledWith(PANEL_PLUGIN, expect.any(String), 15);
    expect(JSON.parse(sendPluginCommand.mock.calls[0][1] as string)).toEqual({
      v: 1,
      action: "get_ack",
      url: "https://music.example.com/bot/main",
      title: "Main Bot",
    });

    // Repeated panel request within 5s cooldown is suppressed
    nowMs += PANEL_GET_REQ_COOLDOWN_MS - 1;
    await manager.handlePluginCommand(
      makeCmd({
        name: PANEL_PLUGIN,
        data: JSON.stringify({ v: 1, action: "get_req" }),
        invokerId: 15,
        invokerUid: "uid-flspeak",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);

    // Allowed again after 5s
    nowMs += 1;
    await manager.handlePluginCommand(
      makeCmd({
        name: PANEL_PLUGIN,
        data: JSON.stringify({ v: 1, action: "get_req" }),
        invokerId: 15,
        invokerUid: "uid-flspeak",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);

    // Unconfigured panel silently ignores get_req without consuming global burst
    config = { locale: "zh", commandPrefix: "!", webPanel: null };
    for (let i = 1; i <= 6; i++) {
      await manager.handlePluginCommand(
        makeCmd({
          name: PANEL_PLUGIN,
          data: JSON.stringify({ v: 1, action: "get_req" }),
          invokerId: 50 + i,
          invokerUid: `uid-noop-${i}`,
        }),
      );
    }
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);
  });

  it("does not advertise command discovery with a prefix too long to send unchanged", async () => {
    config = { locale: "zh", commandPrefix: "musicbot!!", webPanel: null };
    manager.scheduleAnnounce();
    await manager.handlePluginCommand(makeCmd({
      name: COMMANDS_PLUGIN,
      data: JSON.stringify({ v: 1, action: "list_req" }),
    }));

    expect(sendPluginCommand).toHaveBeenCalledTimes(1);
    const identity = JSON.parse(sendPluginCommand.mock.calls[0][1] as string);
    expect(identity.capabilities ?? []).not.toContain(CAP_CHAT_SLASH_COMMANDS);
  });

  it("ignores inbound payloads beyond the protocol byte limit", async () => {
    await manager.handlePluginCommand(makeCmd({
      data: JSON.stringify({ v: 1, action: "query", padding: "中".repeat(MAX_PAYLOAD_BYTES / 2) }),
    }));
    expect(sendPluginCommand).not.toHaveBeenCalled();
  });

  it("enforces global and peer cooldowns when sending replies fails", async () => {
    for (let i = 1; i <= ACK_GLOBAL_BURST; i++) {
      await manager.handlePluginCommand(
        makeCmd({
          name: COMMANDS_PLUGIN,
          data: JSON.stringify({ v: 1, action: "list_req" }),
          invokerId: i,
          invokerUid: `peer-${i}`,
        }),
      );
    }
    expect(sendPluginCommand).toHaveBeenCalledTimes(ACK_GLOBAL_BURST);

    // 5th distinct peer in same millisecond is throttled by global burst
    await manager.handlePluginCommand(
      makeCmd({
        name: COMMANDS_PLUGIN,
        data: JSON.stringify({ v: 1, action: "list_req" }),
        invokerId: 99,
        invokerUid: "peer-99",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(ACK_GLOBAL_BURST);

    // After 500ms, 1 token refills (2/sec)
    nowMs += 500;
    sendPluginCommand.mockRejectedValueOnce(new Error("transient send failure"));
    await manager.handlePluginCommand(
      makeCmd({
        name: COMMANDS_PLUGIN,
        data: JSON.stringify({ v: 1, action: "list_req" }),
        invokerId: 99,
        invokerUid: "peer-99",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(ACK_GLOBAL_BURST + 1);

    // A rejected reply still consumes the global allowance for other peers.
    const otherRequest = makeCmd({
      name: COMMANDS_PLUGIN,
      data: JSON.stringify({ v: 1, action: "list_req" }),
      invokerId: 98,
      invokerUid: "peer-98",
    });
    await manager.handlePluginCommand(otherRequest);
    expect(sendPluginCommand).toHaveBeenCalledTimes(ACK_GLOBAL_BURST + 1);

    // Once a global slot refills, the original peer is still cooling down.
    nowMs += 500;
    await manager.handlePluginCommand({ ...otherRequest, invokerId: 99, invokerUid: "peer-99" });
    expect(sendPluginCommand).toHaveBeenCalledTimes(ACK_GLOBAL_BURST + 1);
    await manager.handlePluginCommand(otherRequest);
    expect(sendPluginCommand).toHaveBeenCalledTimes(ACK_GLOBAL_BURST + 2);
  });

  it("backs off ACK replies and skips 500ms announce retry on TeamSpeak 524 flood error", async () => {
    const floodErr = new ServerError(
      ErrorCode.ClientIsFlooding,
      "spam threshold reached",
      { extraMessage: "retry in 3000ms" },
    );

    // Flood on announce suppresses the 500ms fast retry and pauses ACKs for 3000ms.
    sendPluginCommand.mockRejectedValueOnce(floodErr);
    manager.scheduleAnnounce();
    await Promise.resolve();
    await Promise.resolve();
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);

    nowMs += ANNOUNCE_RETRY_DELAY_MS;
    await vi.advanceTimersByTimeAsync(ANNOUNCE_RETRY_DELAY_MS);
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);

    // Inbound query during flood backoff window is suppressed.
    await manager.handlePluginCommand(
      makeCmd({ data: JSON.stringify({ v: 1, action: "query" }), invokerId: 20, invokerUid: "u-20" }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);

    // After the 3000ms flood backoff elapses, ACKs resume normally.
    nowMs += 3_000;
    await manager.handlePluginCommand(
      makeCmd({ data: JSON.stringify({ v: 1, action: "query" }), invokerId: 20, invokerUid: "u-20" }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);

    // Flood on ACK also triggers backoff and clears on reset().
    sendPluginCommand.mockRejectedValueOnce(floodErr);
    await manager.handlePluginCommand(
      makeCmd({
        name: PANEL_PLUGIN,
        data: JSON.stringify({ v: 1, action: "get_req" }),
        invokerId: 21,
        invokerUid: "u-21",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(3);

    await manager.handlePluginCommand(
      makeCmd({
        name: PANEL_PLUGIN,
        data: JSON.stringify({ v: 1, action: "get_req" }),
        invokerId: 22,
        invokerUid: "u-22",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(3);

    manager.reset();
    await manager.handlePluginCommand(
      makeCmd({
        name: PANEL_PLUGIN,
        data: JSON.stringify({ v: 1, action: "get_req" }),
        invokerId: 22,
        invokerUid: "u-22",
      }),
    );
    expect(sendPluginCommand).toHaveBeenCalledTimes(4);
  });

  it("debounces self-announce over 2s window and emits at most one trailing announce", async () => {
    manager.scheduleAnnounce();
    await Promise.resolve();
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);
    expect(sendPluginCommand).toHaveBeenLastCalledWith(IDENTITY_PLUGIN, expect.any(String), "channel");

    // Two calls inside 2s window coalesce into a single trailing broadcast
    nowMs += 400;
    manager.scheduleAnnounce();
    nowMs += 600;
    manager.scheduleAnnounce();
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);

    nowMs += ANNOUNCE_DEBOUNCE_MS - 1_000;
    await vi.advanceTimersByTimeAsync(ANNOUNCE_DEBOUNCE_MS - 400);
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);
  });

  it("retries failed non-flood announce once after 500ms and cancels pending timers on reset", async () => {
    sendPluginCommand.mockRejectedValueOnce(new Error("channel broadcast error"));
    manager.scheduleAnnounce();
    await Promise.resolve();
    await Promise.resolve();
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);

    nowMs += ANNOUNCE_RETRY_DELAY_MS;
    await vi.advanceTimersByTimeAsync(ANNOUNCE_RETRY_DELAY_MS);
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);

    // Trigger another failure then reset before retry fires
    nowMs += ANNOUNCE_DEBOUNCE_MS;
    sendPluginCommand.mockRejectedValueOnce(new Error("error before disconnect"));
    manager.scheduleAnnounce();
    await Promise.resolve();
    await Promise.resolve();
    expect(sendPluginCommand).toHaveBeenCalledTimes(3);

    manager.reset();
    await vi.advanceTimersByTimeAsync(ANNOUNCE_RETRY_DELAY_MS);
    expect(sendPluginCommand).toHaveBeenCalledTimes(3);
  });

  it("re-checks 2s announce debounce when trailing timer fires after a retry", async () => {
    let rejectFirst!: (err: Error) => void;
    sendPluginCommand.mockImplementationOnce(
      () => new Promise<void>((_res, rej) => { rejectFirst = rej; }),
    );
    manager.scheduleAnnounce(); // t=100_000 (attempt #1 in flight)
    expect(sendPluginCommand).toHaveBeenCalledTimes(1);

    nowMs += 400; // t=100_400 -> schedules trailing for +1600ms (t=102_000)
    manager.scheduleAnnounce();

    nowMs += 200; // t=100_600 -> attempt #1 fails -> schedules 500ms retry (t=101_100)
    rejectFirst(new Error("transient announce fail"));
    await Promise.resolve();
    await Promise.resolve();

    nowMs += 500; // t=101_100 -> retry fires (attempt #2)
    await vi.advanceTimersByTimeAsync(500);
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);

    // At t=102_000 (only 900ms after retry), trailing timer fires and must defer another 1100ms.
    nowMs += 900; // t=102_000
    await vi.advanceTimersByTimeAsync(1_100);
    expect(sendPluginCommand).toHaveBeenCalledTimes(2);

    nowMs += 1_100; // t=103_100 (full 2000ms after retry)
    await vi.advanceTimersByTimeAsync(1_100);
    expect(sendPluginCommand).toHaveBeenCalledTimes(3);
  });

  it("ignores panel get_req when URL fails worst-case wire budget even for a small invokerId", async () => {
    // 1024-byte budget boundary: fits target=1 (9 bytes shorter) but fails worst-case target=-2147483648.
    const borderlineUrl = `https://example.com/${"/".repeat(441)}`;
    expect(buildWebPanelAckJson({ url: borderlineUrl }, 1)).not.toBeNull();
    expect(sanitizeSendableWebPanel({ url: borderlineUrl })).toBeNull();

    config = { locale: "zh", commandPrefix: "!", webPanel: { url: borderlineUrl } };
    await manager.handlePluginCommand(
      makeCmd({ name: PANEL_PLUGIN, data: JSON.stringify({ v: 1, action: "get_req" }), invokerId: 1, invokerUid: "u-1" }),
    );
    expect(sendPluginCommand).not.toHaveBeenCalled();
  });
});
