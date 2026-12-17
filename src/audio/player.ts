import { spawn, execSync, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { accessSync, chmodSync, constants, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpusEncoder, PCM_FRAME_BYTES, type Encoder } from "./encoder.js";
import type { Readable } from "node:stream";
import type { Logger } from "../logger.js";
import type { PlaybackHttpHeaders } from "../music/provider.js";
import { collectFfmpegDiagnostics, type FfmpegDiagnostics } from "./ffmpeg-diagnostics.js";

const require = createRequire(import.meta.url);
const ffmpegPath: string | null = require("ffmpeg-static");

/** 全局 PID 追踪器，防止进程在类实例切换时沦为孤儿进程 （ */
const globalActivePids = new Set<number>();

function isExecutable(binPath: string): boolean {
  try {
    accessSync(binPath, constants.X_OK);
    return true;
  } catch {
    try {
      chmodSync(binPath, 0o755);
      accessSync(binPath, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
}

function ffmpegWorks(bin: string): boolean {
  try {
    execSync(`"${bin}" -version`, { timeout: 5000, stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

const resolvedFfmpeg: string = (() => {
  if (ffmpegWorks("ffmpeg")) return "ffmpeg";
  const isWinPath = ffmpegPath ? /\\/.test(ffmpegPath) || ffmpegPath.endsWith(".exe") : false;
  const onWindows = process.platform === "win32";
  if (ffmpegPath && (onWindows === isWinPath)) {
    if (isExecutable(ffmpegPath) && ffmpegWorks(ffmpegPath)) return ffmpegPath;
  }
  return "ffmpeg";
})();

export function getFfmpegCommand(): string {
  return resolvedFfmpeg;
}

function safeFfmpegSpawnError(err: Error): Error {
  // Node spawn errors include spawnargs; Pino's Error serializer copies them,
  // including the signed input URL. Preserve a known OS category only.
  const allowedCodes = new Set(["ENOENT", "EACCES", "EPERM", "ENOEXEC", "EMFILE", "ENFILE", "ENOMEM", "EAGAIN", "EINVAL"]);
  const code = (err as NodeJS.ErrnoException).code;
  const safeCode = typeof code === "string" && allowedCodes.has(code) ? code : undefined;
  const safeError = new Error(`FFmpeg failed to start${safeCode ? ` (${safeCode})` : ""}`);
  if (safeCode) Object.assign(safeError, { code: safeCode });
  return safeError;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

// Old jdymusic CDN paths (e.g. /jdymusic/obj/...) RST direct Node-stack
// requests on Windows; same URL works when fetched via WinHTTP. Empirically,
// /jd-musicrep-ts/ and /ymusic/ paths do not have this restriction.
export function shouldUsePowerShellDownload(
  url: string,
  platform: string = process.platform,
): boolean {
  return platform === "win32" && url.includes("/jdymusic/");
}

export function cleanupTempDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort
  }
}

export function buildFfmpegArgs(
  url: string,
  seekSeconds: number,
  httpHeaders?: PlaybackHttpHeaders,
  loudnessNormalization = false,
): string[] {
  const args: string[] = ["-nostats"];
  let httpHostname: string | null = null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      httpHostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
    }
  } catch {
    // Local paths and malformed URLs must not inherit CDN-specific options.
  }
  const isHttp = httpHostname !== null;
  const isBilibili = httpHostname !== null &&
    ["bilivideo.com", "bilivideo.cn", "bilibili.com", "szbdyd.com", "mountaintoys.cn"].some(
      domain => httpHostname === domain || httpHostname.endsWith(`.${domain}`),
    );

  // Provider-supplied headers are used for finite Subsonic HTTP files.
  const finiteProviderStream = isHttp && httpHeaders !== undefined;
  if (finiteProviderStream) {
    args.push(
      "-protocol_whitelist", "http,https,tcp,tls,httpproxy",
      "-user_agent", httpHeaders.userAgent, "-headers", `Accept: ${httpHeaders.accept}\r\n`,
    );
  } else if (isBilibili) {
    args.push(
      "-headers",
      `Referer: https://www.bilibili.com\r\nUser-Agent: ${BROWSER_UA}\r\n`,
    );
  } else if (isHttp && (url.includes("music.126.net") || url.includes("music.163.com"))) {
    args.push(
      "-headers",
      `Referer: https://music.163.com/\r\nUser-Agent: ${BROWSER_UA}\r\n`,
    );
  }

  if (isHttp) {
    args.push("-reconnect", "1");
    if (!finiteProviderStream) {
      // Only Bilibili's long CDN streams need recovery on premature EOF (#89).
      // Reconnecting on normal EOF replays finite files on non-Range servers
      // and keeps loudnorm from flushing its final frames to the queue.
      if (isBilibili) args.push("-reconnect_at_eof", "1");
      args.push("-reconnect_streamed", "1");
    }
    args.push(
      "-reconnect_delay_max", "30",
      "-reconnect_on_network_error", "1",
      "-reconnect_on_http_error", finiteProviderStream ? "5xx" : "4xx,5xx",
    );
  }
  // B站's CDN serves Range requests, so seek input-side: FFmpeg jumps straight
  // to the byte offset. Output-side seek would download and decode everything
  // before the target first — minutes for a resume deep into a 3-hour video
  // (#161), long enough to trip the stall watchdog.
  const inputSideSeek = isBilibili;
  if (seekSeconds > 0 && inputSideSeek) args.push("-ss", String(seekSeconds));
  args.push("-i", url);
  // Output-side seek (after -i): works on CDNs that reject Range/keyframe seeks (NetEase music.126.net).
  if (seekSeconds > 0 && !inputSideSeek) args.push("-ss", String(seekSeconds));
  // One-pass EBU R128 measurement and correction keeps streaming playback possible.
  // loudnorm oversamples internally; the PCM output still matches the Opus frame clock.
  if (loudnessNormalization) args.push("-af", "loudnorm=I=-16:TP=-1.5:LRA=11");
  args.push("-f", "s16le", "-ar", "48000", "-ac", "2", "-acodec", "pcm_s16le", "-");

  return args;
}

/**
 * Decide whether to end the current track when FFmpeg is still alive but has
 * produced no decodable audio for `emptyAttempts` consecutive frame ticks.
 *
 * - Near the song end we end quickly (`maxEmptyAttempts`): a normal EOF.
 * - Far from the end we wait much longer (`maxStallAttempts`) before giving up,
 *   so a transient buffer underrun on a healthy stream does NOT cause a false
 *   skip — but a genuinely dead stream (e.g. a long B站 stream whose CDN session
 *   expired mid-playback, #89) still recovers by advancing instead of going
 *   permanently silent.
 */
export function shouldEndOnStall(
  emptyAttempts: number,
  isNearEnd: boolean,
  maxEmptyAttempts: number,
  maxStallAttempts: number,
): boolean {
  if (isNearEnd && emptyAttempts >= maxEmptyAttempts) return true;
  if (emptyAttempts >= maxStallAttempts) return true;
  return false;
}

/**
 * Maps a 0-100 volume value to a linear PCM gain factor (#84).
 *
 * Continuous and strictly monotonic over [0,100]: 0 at vol 0 and exactly 1.0 at
 * vol 100. The previous mapping was a two-piece step — gain = (vol/100)*0.2 for
 * vol<100 (so the whole 0-99 range only spanned 0..0.198, making 80->99 feel
 * flat) then a raw passthrough at vol===100 (a ~5x jump). This single curve keeps
 * the low end gentle but ramps smoothly toward full loudness near the top, so the
 * slider feels proportional with no dead zone and no discontinuity at 100.
 */
export function volumeToFactor(volume: number): number {
  const x = Math.max(0, Math.min(100, volume)) / 100;
  return 0.2 * x + 0.8 * Math.pow(x, 8);
}

export interface PlayerEvents {
  frame: (opusFrame: Buffer, decodedMs?: number) => void;
  trackEnd: (reason?: "clean-eof") => void;
  error: (err: Error) => void;
}

export type PlayerState = "idle" | "playing" | "paused";

const FRAME_DURATION_MS = 20;

export class AudioPlayer extends EventEmitter {
  private ffmpeg: ChildProcess | null = null;
  private ffmpegDiagnostics: FfmpegDiagnostics | null = null;
  private readonly intentionalCleanup = new WeakSet<ChildProcess>();
  private encoder: Encoder;
  private state: PlayerState = "idle";
  private volume = 75;
  private loudnessNormalization = false;
  /**
   * A transient gain envelope layered on top of the persisted user volume.
   * Voice ducking drives this value; keeping it separate means a temporary
   * attenuation can never leak into the saved volume setting.
   */
  private duckingRampStartGain = 1;
  private duckingTargetGain = 1;
  private duckingRampStartedAt = 0;
  private duckingRampDurationMs = 0;
  private pcmBuffer: Buffer = Buffer.alloc(0);
  private transitionSilence = false;
  private pauseFrames = 0;
  private resumeSilenceFrames = 0;
  private stopAfterPauseTail = false;
  private transportRampStart: number | null = null;
  private transportRampEnd: number | null = null;
  private transportRampFrom = 1;
  private transportRampTo = 1;
  private logger: Logger;
  private frameLoopRunning = false;
  private nextFrameTime = 0;
  private currentUrl = "";
  private currentHttpHeaders?: PlaybackHttpHeaders;
  private seekOffset = 0;
  private framesPlayed = 0;
  private sessionId = 0;
  private static readonly BUFFER_HIGH_WATER = 640 * 1024;
  private static readonly BUFFER_LOW_WATER = 256 * 1024;
  private ffmpegPaused = false;
  private ffmpegExitedCleanly = false;
  private spawnFailed = false;
  private consecutiveFailures = 0;
  private static readonly MAX_CONSECUTIVE_FAILURES = 3;
  private healthyFrames = 0;
  private static readonly HEALTHY_FRAME_RESET = 50; // ~1 second of audio
  private downloader: ChildProcess | null = null;
  private currentTempDir: string | null = null;
  private emptyFrameAttempts = 0;
  private static readonly MAX_EMPTY_ATTEMPTS = 250; // ~5秒的20ms帧循环（增加容错）
  // Far-from-end stall watchdog (#89): if FFmpeg is alive but produces no audio
  // for this many consecutive frame ticks (~60s at 20ms/frame), treat the stream
  // as dead and advance instead of staying silent forever. Set high so a normal
  // transient underrun never trips it.
  private static readonly MAX_STALL_ATTEMPTS = 3000;
  private currentSongDuration = 0; // 当前歌曲总时长（秒）

  // --- External PCM mode (Stage 2: go-librespot Spotify sidecar) ---
  // When true, PCM arrives from a long-lived external Readable instead of a
  // per-URL ffmpeg: this.ffmpeg stays null, and the underrun-driven trackEnd
  // branches are suppressed (advance is driven by the controller, not EOF).
  //
  // CORRECTION C2: externalStream is the backend's LONG-LIVED, SHARED ffmpeg
  // stdout (one stream reused across every track). Teardown must DETACH (remove
  // the listeners we added + pause), never destroy it. We keep references to the
  // exact handler functions so detach can removeListener precisely.
  private externalMode = false;
  private externalStream: Readable | null = null;
  private onExternalEnd: (() => void) | null = null;
  private externalDataHandler: ((chunk: Buffer) => void) | null = null;
  private externalEndHandler: (() => void) | null = null;
  private externalErrorHandler: ((err: Error) => void) | null = null;

  constructor(logger: Logger) {
    super();
    this.encoder = createOpusEncoder();
    this.logger = logger;
  }

  /** Applies to newly opened FFmpeg inputs. The current playback process keeps its filter. */
  setLoudnessNormalization(enabled: boolean): void {
    this.loudnessNormalization = enabled;
  }

  play(url: string, seekSeconds = 0, songDuration = 0, httpHeaders?: PlaybackHttpHeaders): void {
    // 1. 停止当前所有播放，自增 sessionId 屏蔽旧回调 （
    this.stop(true);

    const currentSessionId = this.sessionId; 
    this.currentUrl = url;
    this.currentHttpHeaders = httpHeaders;
    this.seekOffset = seekSeconds;
    this.framesPlayed = 0;
    this.healthyFrames = 0;
    this.ffmpegPaused = false;
    this.spawnFailed = false;
    this.emptyFrameAttempts = 0;
    this.currentSongDuration = songDuration;

    if (this.consecutiveFailures >= AudioPlayer.MAX_CONSECUTIVE_FAILURES) {
      this.logger.error({ failures: this.consecutiveFailures }, "FFmpeg failures limit reached");
      this.stop();
      this.emit("error", new Error("ffmpeg unavailable"));
      return;
    }

    if (!httpHeaders && shouldUsePowerShellDownload(url)) {
      this.playViaPowerShellDownload(url, seekSeconds, currentSessionId);
      return;
    }

    const args = buildFfmpegArgs(url, seekSeconds, httpHeaders, this.loudnessNormalization);

    const ffmpegBin = getFfmpegCommand();
    this.ffmpeg = spawn(ffmpegBin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const child = this.ffmpeg;
    const diagnostics = collectFfmpegDiagnostics(child.stderr);
    this.ffmpegDiagnostics = diagnostics;
    
    const currentPid = this.ffmpeg.pid;
    if (currentPid) {
      globalActivePids.add(currentPid);
      this.logger.debug({ pid: currentPid, sessionId: currentSessionId }, "FFmpeg spawned");
    }

    this.ffmpeg.stdout!.on("data", (chunk: Buffer) => {
      // 2. 严格校验 sessionId，防止老进程的数据混入新播放请求 （
      if (this.sessionId !== currentSessionId) {
        return;
      }
      
      this.pcmBuffer = Buffer.concat([this.pcmBuffer, chunk]);
      if (this.pcmBuffer.length > AudioPlayer.BUFFER_HIGH_WATER && !this.ffmpegPaused && this.ffmpeg?.stdout) {
        this.ffmpeg.stdout.pause();
        this.ffmpegPaused = true;
      }
    });

    this.ffmpeg.on("exit", (code, signal) => {
      if (currentPid) globalActivePids.delete(currentPid);
      
      // 只有当前会话的进程结束才置空变量
      if (this.sessionId === currentSessionId) {
        this.ffmpeg = null;
        this.ffmpegExitedCleanly = code === 0 && signal === null;
      }
    });

    // close follows stderr's end, so final unterminated diagnostics are ready.
    this.ffmpeg.on("close", (code, signal) => {
      const context = { pid: currentPid, sessionId: currentSessionId, code, signal };
      if (!this.intentionalCleanup.has(child) && ((typeof code === "number" && code !== 0) || signal !== null)) {
        this.logger.warn({ ...context, stderr: diagnostics.getTail() }, "FFmpeg exited");
      } else {
        this.logger.info(context, "FFmpeg exited");
      }
    });

    this.ffmpeg.on("error", (err) => {
      if (this.sessionId === currentSessionId) {
        this.spawnFailed = true;
        this.consecutiveFailures++;
        this.emit("error", safeFfmpegSpawnError(err));
      }
    });

    this.state = "playing";
    this.startFrameLoop();
  }

  private playViaPowerShellDownload(url: string, seekSeconds: number, sessionId: number): void {
    const tempDir = mkdtempSync(join(tmpdir(), "tsbot-jdymusic-"));
    const tempFile = join(tempDir, "song.audio");
    this.currentTempDir = tempDir;

    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      "$wc = New-Object System.Net.WebClient",
      "$wc.Headers.Add('User-Agent', $env:DL_UA)",
      "$wc.Headers.Add('Referer', $env:DL_REFERER)",
      "$wc.DownloadFile($env:DL_URL, $env:DL_OUT)",
    ].join("; ");

    this.logger.debug({ sessionId, tempFile }, "Downloading via PowerShell (jdymusic CDN)");

    const ps = spawn(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript],
      {
        env: {
          ...process.env,
          DL_URL: url,
          DL_OUT: tempFile,
          DL_UA: BROWSER_UA,
          DL_REFERER: "https://music.163.com/",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.downloader = ps;

    const diagnostics = collectFfmpegDiagnostics(ps.stderr);

    ps.on("exit", (code, signal) => {
      if (this.sessionId !== sessionId) {
        cleanupTempDir(tempDir);
        return;
      }
      this.downloader = null;
      if (code !== 0) {
        this.spawnFailed = true;
        this.consecutiveFailures++;
        this.state = "idle";
        cleanupTempDir(tempDir);
        this.currentTempDir = null;
        this.emit("error", new Error(`PowerShell download exited ${code}`));
        return;
      }
      this.spawnFfmpegFromFile(tempFile, seekSeconds, sessionId);
    });

    ps.on("close", (code, signal) => {
      if (!this.intentionalCleanup.has(ps) && ((typeof code === "number" && code !== 0) || signal !== null)) {
        this.logger.warn({ pid: ps.pid, sessionId, code, signal, stderr: diagnostics.getTail() }, "PowerShell download failed");
      }
    });

    ps.on("error", (err) => {
      if (this.sessionId !== sessionId) return;
      this.downloader = null;
      this.spawnFailed = true;
      this.consecutiveFailures++;
      cleanupTempDir(tempDir);
      this.currentTempDir = null;
      this.emit("error", err);
    });

    // Mark playing but DO NOT start the frame loop here — the loop's
    // "no ffmpeg + empty buffer → trackEnd" branch would fire on the very
    // first tick, before the PowerShell download even completes. The
    // frame loop is started inside spawnFfmpegFromFile() once ffmpeg is
    // alive and producing PCM.
    this.state = "playing";
  }

  private spawnFfmpegFromFile(tempFile: string, seekSeconds: number, sessionId: number): void {
    if (this.sessionId !== sessionId) {
      if (this.currentTempDir) {
        cleanupTempDir(this.currentTempDir);
        this.currentTempDir = null;
      }
      return;
    }

    const args = buildFfmpegArgs(tempFile, seekSeconds, undefined, this.loudnessNormalization);
    const ffmpegBin = getFfmpegCommand();
    this.ffmpeg = spawn(ffmpegBin, args, { stdio: ["ignore", "pipe", "pipe"] });
    const child = this.ffmpeg;
    const diagnostics = collectFfmpegDiagnostics(child.stderr);
    this.ffmpegDiagnostics = diagnostics;

    const currentPid = this.ffmpeg.pid;
    if (currentPid) {
      globalActivePids.add(currentPid);
      this.logger.debug({ pid: currentPid, sessionId }, "FFmpeg spawned (from temp file)");
    }
    const tempDirToCleanup = this.currentTempDir;

    this.ffmpeg.stdout!.on("data", (chunk: Buffer) => {
      if (this.sessionId !== sessionId) return;
      this.pcmBuffer = Buffer.concat([this.pcmBuffer, chunk]);
      if (this.pcmBuffer.length > AudioPlayer.BUFFER_HIGH_WATER && !this.ffmpegPaused && this.ffmpeg?.stdout) {
        this.ffmpeg.stdout.pause();
        this.ffmpegPaused = true;
      }
    });

    this.ffmpeg.on("exit", (code, signal) => {
      if (currentPid) globalActivePids.delete(currentPid);
      if (this.sessionId === sessionId) {
        this.ffmpeg = null;
        this.ffmpegExitedCleanly = code === 0 && signal === null;
        if (this.currentTempDir === tempDirToCleanup) this.currentTempDir = null;
      }
      if (tempDirToCleanup) cleanupTempDir(tempDirToCleanup);
    });

    this.ffmpeg.on("close", (code, signal) => {
      const context = { pid: currentPid, sessionId, code, signal };
      if (!this.intentionalCleanup.has(child) && ((typeof code === "number" && code !== 0) || signal !== null)) {
        this.logger.warn({ ...context, stderr: diagnostics.getTail() }, "FFmpeg exited");
      } else {
        this.logger.info(context, "FFmpeg exited");
      }
    });

    this.ffmpeg.on("error", (err) => {
      if (this.sessionId === sessionId) {
        this.spawnFailed = true;
        this.consecutiveFailures++;
        this.emit("error", safeFfmpegSpawnError(err));
      }
    });

    // Now that ffmpeg is producing PCM, run the frame loop.
    this.startFrameLoop();
  }

  /**
   * External-PCM mode (Stage 2 go-librespot Spotify sidecar).
   *
   * Feeds an already-normalized 48kHz/s16le/stereo PCM Readable (the
   * go-librespot FIFO -> ffmpeg output) straight into the existing pcmBuffer +
   * 20ms frame loop + Opus encoder + "frame" emission, WITHOUT spawning a
   * per-URL ffmpeg. The url play() path is left completely untouched.
   *
   * Track advance is NOT driven by buffer underrun here (the sidecar stream is
   * continuous and never EOFs per song); the caller drives advance via the
   * SpotifyController "trackEnded" WebSocket event. onExternalEnd fires only if
   * the underlying readable itself ends or errors.
   *
   * CORRECTION C2: the readable is the backend's long-lived, SHARED ffmpeg
   * stdout reused across every track — a gapless track change is just LATER PCM
   * on this SAME already-attached stream (no re-attach). Teardown DETACHES
   * (removes our listeners + pauses); it never destroys the shared stream.
   */
  playPcmStream(readable: Readable, opts: { onExternalEnd?: () => void } = {}): void {
    // 1. Fence current playback: stop() bumps sessionId, clears pcmBuffer, kills
    //    any ffmpeg, and DETACHES (never destroys) any prior external stream.
    this.stop(true);

    const currentSessionId = this.sessionId;
    this.externalMode = true;
    this.externalStream = readable;
    this.onExternalEnd = opts.onExternalEnd ?? null;
    // Leave this.ffmpeg = null; clear currentUrl so seek() cannot respawn ffmpeg.
    this.currentUrl = "";
    this.currentHttpHeaders = undefined;
    this.seekOffset = 0;
    this.framesPlayed = 0;
    this.healthyFrames = 0;
    this.ffmpegPaused = false;
    this.spawnFailed = false;
    this.emptyFrameAttempts = 0;
    this.currentSongDuration = 0;

    // Same ingestion + high-water backpressure as the ffmpeg.stdout handler,
    // but pausing the Readable instead of ffmpeg.stdout. sessionId-guarded so
    // stale sidecar PCM can't leak into a new track after stop()/skip. Handler
    // refs are stored so detach can remove exactly these listeners (C2).
    const onData = (chunk: Buffer): void => {
      if (this.sessionId !== currentSessionId) return;
      this.pcmBuffer = Buffer.concat([this.pcmBuffer, chunk]);
      if (
        this.pcmBuffer.length > AudioPlayer.BUFFER_HIGH_WATER &&
        !this.ffmpegPaused &&
        this.externalStream === readable
      ) {
        readable.pause();
        this.ffmpegPaused = true;
      }
    };
    const onEnd = (): void => {
      if (this.sessionId !== currentSessionId) return;
      this.onExternalEnd?.();
    };
    const onError = (err: Error): void => {
      if (this.sessionId !== currentSessionId) return;
      this.logger.warn({ err }, "External PCM stream error");
      this.onExternalEnd?.();
    };

    this.externalDataHandler = onData;
    this.externalEndHandler = onEnd;
    this.externalErrorHandler = onError;

    readable.on("data", onData);
    readable.on("end", onEnd);
    readable.on("error", onError);

    // CORRECTION C1: explicitly resume a re-attached, previously-paused Readable.
    // The backend's SHARED stdout is reused across every track; a prior non-spotify
    // advance ran stop() -> detachExternalStream() which pause()d it (state.flowing =
    // false). Node's Readable.on('data') only auto-resumes when flowing !== false, so
    // re-attaching a paused stream would leave it stuck: onData never fires, pcmBuffer
    // stays empty, and a later Spotify track plays only silence. resume() is safe/
    // idempotent on a first attach (never-paused/already-flowing) stream.
    readable.resume();

    this.state = "playing";
    this.startFrameLoop();
  }

  /**
   * CORRECTION C2: DETACH, never destroy. The external readable is the backend's
   * long-lived, SHARED ffmpeg stdout reused across every track; destroying it
   * would kill the sidecar pipe for all future tracks. Remove only the listeners
   * WE added and pause the flow so stale PCM stops landing in pcmBuffer, then
   * clear the external-mode state.
   */
  private detachExternalStream(): void {
    const stream = this.externalStream;
    if (stream) {
      if (this.externalDataHandler) stream.off("data", this.externalDataHandler);
      if (this.externalEndHandler) stream.off("end", this.externalEndHandler);
      if (this.externalErrorHandler) stream.off("error", this.externalErrorHandler);
      try {
        stream.pause();
      } catch {
        /* best-effort: never destroy the shared sidecar stream */
      }
    }
    this.externalDataHandler = null;
    this.externalEndHandler = null;
    this.externalErrorHandler = null;
    this.externalStream = null;
    this.externalMode = false;
    this.onExternalEnd = null;
  }

  stopWithFade(): void {
    if (this.externalMode || this.state === "idle") {
      this.stop();
      return;
    }
    this.stopAfterPauseTail = true;
    if (this.state === "playing") {
      this.pauseFrames = 9;
      this.setTransportRamp(0, 0, 5);
      this.state = "paused";
    } else if (this.pauseFrames === 0) {
      this.stop();
    }
  }

  stop(keepAlive = false): void {
    const wasRunning = this.frameLoopRunning;
    const deadline = this.nextFrameTime;
    this.transitionSilence = keepAlive;
    this.stopAfterPauseTail = false;
    // 3. 递增 ID 是最有效的逻辑“隔离墙”
    this.sessionId++; 
    this.frameLoopRunning = false;
    
    // 立即清空缓冲区，确保切歌瞬间静音 （
    this.pcmBuffer = Buffer.alloc(0);
    this.ffmpegDiagnostics = null;

    if (this.ffmpeg) {
      const procToKill = this.ffmpeg;
      const pidToKill = procToKill.pid;
      this.ffmpeg = null;

      if (pidToKill) {
        this.forceCleanup(procToKill, pidToKill);
      }
    }

    if (this.downloader) {
      const ps = this.downloader;
      this.downloader = null;
      this.intentionalCleanup.add(ps);
      try { ps.kill("SIGTERM"); } catch { /* already gone */ }
    }

    if (this.currentTempDir) {
      cleanupTempDir(this.currentTempDir);
      this.currentTempDir = null;
    }

    // CORRECTION C2: tear down external mode by DETACHING (remove our listeners +
    // pause) — never destroy the shared, long-lived sidecar stream. The
    // sessionId++ above already fences the external data/end/error handlers.
    this.detachExternalStream();

    this.ffmpegPaused = false;
    this.spawnFailed = false;
    this.ffmpegExitedCleanly = false;
    this.state = "idle";
    this.currentUrl = "";
    this.currentHttpHeaders = undefined;
    this.seekOffset = 0;
    this.framesPlayed = 0;
    this.healthyFrames = 0;
    this.pauseFrames = 0;
    this.resumeSilenceFrames = 0;
    this.transportRampStart = null;
    this.transportRampEnd = null;
    this.transportRampFrom = 1;
    this.transportRampTo = 1;
    if (keepAlive) {
      this.frameLoopRunning = true;
      this.nextFrameTime = wasRunning ? Math.max(performance.now(), deadline - FRAME_DURATION_MS) : performance.now();
      this.scheduleNextFrame();
    }
  }

  private forceCleanup(proc: ChildProcess, pid: number): void {
    this.intentionalCleanup.add(proc);
    if (!globalActivePids.has(pid)) return;

    try {
      proc.kill("SIGTERM");
    } catch (e) { /* ignore */ }

    const killTimeout = setTimeout(() => {
      try {
        process.kill(pid, 0); 
        process.kill(pid, "SIGKILL");
      } catch (e) {
      } finally {
        globalActivePids.delete(pid);
      }
    }, 1500);

    proc.unref();
    proc.once("exit", () => {
      clearTimeout(killTimeout);
      globalActivePids.delete(pid);
    });
  }

  private startFrameLoop(): void {
    if (this.frameLoopRunning) return;
    this.frameLoopRunning = true;
    this.nextFrameTime = performance.now();
    this.scheduleNextFrame();
  }

  private scheduleNextFrame(): void {
    if (!this.frameLoopRunning) return;
    const loopSessionId = this.sessionId;
    this.nextFrameTime += FRAME_DURATION_MS;
    const delay = Math.max(0, this.nextFrameTime - performance.now());

    setTimeout(() => {
      // 这里的校验能防止旧的定时器回调处理新 Session 的逻辑 （
      if (loopSessionId !== this.sessionId || !this.frameLoopRunning) return;

      const framesBeforeTick = this.framesPlayed;
      if (this.state === "paused") {
        if (this.pauseFrames > 0) {
          this.pauseFrames--;
          if (this.pauseFrames > 3) this.sendNextFrame();
          else this.emitSilenceFrame(false);
        } else {
          this.nextFrameTime = performance.now();
          if (this.stopAfterPauseTail) {
            this.stop();
            return;
          }
        }
      }
      else if (this.state === "idle" && this.transitionSilence) this.emitSilenceFrame(false);
      else if (this.state === "playing" && this.resumeSilenceFrames > 0) {
        this.resumeSilenceFrames--;
        this.emitSilenceFrame(false);
      }
      else if (this.state === "playing") this.sendNextFrame();
      const frameSent = this.framesPlayed > framesBeforeTick;

      // 检测pcmBuffer不足PCM_FRAME_BYTES导致连续循环卡死：
      // 条件1: FFmpeg仍在运行但缓冲区不足一帧，且连续多次无法获取数据
      // 条件2: 已播放时间接近歌曲结尾（最后5秒内）或未知时长
      const elapsed = this.getElapsed();
      const isNearEnd = this.currentSongDuration > 0 
        ? (this.currentSongDuration - elapsed) <= 5 // 距离结尾不足5秒
        : true; // 未知时长时保守处理
      
      // External mode: the sidecar PCM stream is continuous and never EOFs per
      // song; a transient underrun must NOT end the track (advance is driven by
      // the controller). Skip BOTH drain/stall branches while externalMode.
      //
      // R3-4: gate BOTH end-detection branches on state==="playing". While paused
      // the loop still ticks (so a resumed stream can refill), but it must NOT
      // accumulate stall attempts or emit trackEnd — otherwise pausing a stalled/
      // unknown-duration stream would auto-advance ~5s later. Because the if is
      // now false while paused, the else resets emptyFrameAttempts to 0, so a
      // resumed healthy stream starts fresh and never ends instantly.
      // A healthy paced source can supply exactly one frame per tick, leaving
      // no reserve after sendNextFrame. Count only ticks without emitted audio.
      if (this.state === "playing" && !this.externalMode && !frameSent && this.ffmpeg !== null && this.pcmBuffer.length < PCM_FRAME_BYTES) {
        this.emptyFrameAttempts++;
        
        // End the track when FFmpeg has gone silent: quickly if we're near the
        // end (normal EOF), or after a much longer stall window if we're not
        // (a dead/expired stream — #89 — so playback recovers instead of going
        // permanently silent).
        if (
          shouldEndOnStall(
            this.emptyFrameAttempts,
            isNearEnd,
            AudioPlayer.MAX_EMPTY_ATTEMPTS,
            AudioPlayer.MAX_STALL_ATTEMPTS,
          )
        ) {
          this.logger.info({
            sessionId: this.sessionId,
            emptyAttempts: this.emptyFrameAttempts,
            bufferSize: this.pcmBuffer.length,
            elapsed: Math.round(elapsed),
            duration: this.currentSongDuration,
            remaining: Math.round(this.currentSongDuration - elapsed),
            nearEnd: isNearEnd,
            stderr: this.ffmpegDiagnostics?.getTail() ?? "",
          }, "FFmpeg stopped outputting data, ending track");
          this.frameLoopRunning = false;
          // The outer gate guarantees state==="playing" here, so no !=="idle"
          // guard is needed: end the track directly.
          this.state = "idle";
          // 清理FFmpeg进程
          if (this.ffmpeg) {
            const procToKill = this.ffmpeg;
            const pidToKill = procToKill.pid;
            this.ffmpeg = null;
            if (pidToKill) {
              this.forceCleanup(procToKill, pidToKill);
            }
          }
          this.consecutiveFailures = 0;
          this.emit("trackEnd");
          return;
        }
      } else {
        // 成功获取数据或FFmpeg已结束，重置计数器
        this.emptyFrameAttempts = 0;
      }

      // R3-4: likewise gated on state==="playing" — a drained/EOF'd stream must
      // not emit trackEnd while paused; end-detection resumes on resume().
      if (this.state === "playing" && !this.externalMode && !this.ffmpeg && !this.downloader && this.pcmBuffer.length < PCM_FRAME_BYTES) {
        this.frameLoopRunning = false;
        // Outer gate guarantees state==="playing"; end directly (no !=="idle" guard).
        this.state = "idle";
        if (!this.spawnFailed) {
          this.consecutiveFailures = 0;
          this.emit("trackEnd", this.ffmpegExitedCleanly ? "clean-eof" : undefined);
        }
        return;
      }
      this.scheduleNextFrame();
    }, delay);
  }

  private sendNextFrame(): void {
    if (this.pcmBuffer.length < PCM_FRAME_BYTES) {
      // Keep the voice timeline continuous while the source is preparing/stalled.
      // URL silence must not advance elapsed time or hide the stall watchdog.
      if (this.externalMode || this.ffmpeg || this.downloader || this.transitionSilence) this.emitSilenceFrame(this.externalMode);
      return;
    }
    this.transitionSilence = false;
    const pcmFrame = this.pcmBuffer.subarray(0, PCM_FRAME_BYTES);
    this.pcmBuffer = this.pcmBuffer.subarray(PCM_FRAME_BYTES);

    if (this.ffmpegPaused && this.pcmBuffer.length < AudioPlayer.BUFFER_LOW_WATER) {
      if (this.externalMode && this.externalStream) {
        this.externalStream.resume();
        this.ffmpegPaused = false;
      } else if (this.ffmpeg?.stdout) {
        this.ffmpeg.stdout.resume();
        this.ffmpegPaused = false;
      }
    }

    try {
      const adjusted = this.applyVolume(pcmFrame);
      const opusFrame = this.encoder.encode(adjusted);
      this.emit("frame", opusFrame, FRAME_DURATION_MS);
      this.framesPlayed++;
      this.healthyFrames++;
      if (this.healthyFrames >= AudioPlayer.HEALTHY_FRAME_RESET) {
        this.consecutiveFailures = 0;
        this.healthyFrames = 0;
      }
    } catch (err) {
      this.emit("error", err as Error);
    }
  }

  private emitSilenceFrame(advanceTimeline = true): void {
    try {
      const opusFrame = this.encoder.encode(Buffer.alloc(PCM_FRAME_BYTES));
      this.emit("frame", opusFrame);
      if (advanceTimeline) this.framesPlayed++;
    } catch (err) {
      this.emit("error", err as Error);
    }
  }

  private applyVolume(pcm: Buffer): Buffer {
    const baseFactor = volumeToFactor(this.volume);
    const now = performance.now();
    const startDuckingGain = this.duckingGainAt(now);
    const endDuckingGain = this.duckingGainAt(now + FRAME_DURATION_MS);
    const startTransportGain = this.transportGainAt(now);
    const endTransportGain = this.transportGainAt(now + FRAME_DURATION_MS);
    const startFactor = baseFactor * startDuckingGain * startTransportGain;
    const endFactor = baseFactor * endDuckingGain * endTransportGain;

    if (startFactor >= 1 && endFactor >= 1) {
      return Buffer.from(pcm);
    }

    const out = Buffer.alloc(pcm.length);
    // Most frames are outside the short attack/release windows. Preserve the
    // old constant-factor hot path instead of doing interpolation per sample.
    if (startFactor === endFactor) {
      for (let i = 0; i < pcm.length; i += 2) {
        const sample = Math.round(pcm.readInt16LE(i) * startFactor);
        out.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), i);
      }
      return out;
    }

    // PCM is fixed at stereo s16le. Use one gain for each L/R pair so a ramp
    // never creates a tiny channel imbalance, and span the whole 20 ms frame.
    const stereoFrames = Math.max(1, Math.ceil(pcm.length / 4));
    for (let i = 0; i < pcm.length; i += 2) {
      const frameIndex = Math.floor(i / 4);
      const progress = stereoFrames === 1 ? 0 : frameIndex / (stereoFrames - 1);
      const factor = startFactor + (endFactor - startFactor) * progress;
      const sample = Math.round(pcm.readInt16LE(i) * factor);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), i);
    }
    return out;
  }

  private setTransportRamp(target: number, delayFrames = 0, durationFrames = 3): void {
    const now = performance.now();
    const from = this.transportGainAt(now);
    this.transportRampStart = now + FRAME_DURATION_MS * delayFrames;
    this.transportRampEnd = this.transportRampStart + FRAME_DURATION_MS * durationFrames;
    this.transportRampFrom = from;
    this.transportRampTo = target;
  }

  private transportGainAt(at: number): number {
    if (this.transportRampStart === null || this.transportRampEnd === null) return this.transportRampTo;
    const progress = Math.max(0, Math.min(1, (at - this.transportRampStart) / (this.transportRampEnd - this.transportRampStart)));
    if (progress >= 1) {
      this.transportRampStart = null;
      this.transportRampEnd = null;
    }
    return this.transportRampFrom + (this.transportRampTo - this.transportRampFrom) * progress;
  }

  private duckingGainAt(at: number): number {
    if (this.duckingRampDurationMs <= 0) return this.duckingTargetGain;

    const progress = Math.max(
      0,
      Math.min(1, (at - this.duckingRampStartedAt) / this.duckingRampDurationMs),
    );
    return (
      this.duckingRampStartGain +
      (this.duckingTargetGain - this.duckingRampStartGain) * progress
    );
  }

  // NOTE: in external (Spotify sidecar) mode getElapsed() is frame-count based
  // (framesPlayed includes silence frames emitted on underrun) and therefore
  // only APPROXIMATE — the authoritative position is the controller's live
  // status.track.position. This approximation is acceptable for Spotify.
  getElapsed(): number { return this.seekOffset + (this.framesPlayed * FRAME_DURATION_MS) / 1000; }
  seek(seconds: number): void {
    // External (Spotify sidecar) mode: local seek is a no-op. Respawning ffmpeg
    // on the spotify: sentinel would collide with the continuous PCM source;
    // transport is delegated to the SpotifyController by the caller (Task 7).
    if (this.externalMode) return;
    if (this.currentUrl && Number.isFinite(seconds) && seconds >= 0) {
      const paused = this.state === "paused";
      this.play(this.currentUrl, seconds, this.currentSongDuration, this.currentHttpHeaders);
      if (paused && this.state === "playing") this.pause();
    }
  }
  pause(): void {
    if (this.state === "playing") {
      this.pauseFrames = 9;
      this.setTransportRamp(0, 0, 5);
      this.state = "paused";
    }
  }
  resume(): void { if (this.state === "paused") { this.pauseFrames = 0; this.resumeSilenceFrames = 3; this.setTransportRamp(1, 3, 5); this.state = "playing"; } }
  resetFailures(): void { this.consecutiveFailures = 0; }
  setVolume(vol: number): void { this.volume = Math.max(0, Math.min(100, vol)); }
  getVolume(): number { return this.volume; }
  /** Set the temporary voice-ducking gain (0=silent, 1=unchanged). */
  setDuckingGain(gain: number, rampMs = 0): void {
    if (!Number.isFinite(gain)) return;

    const now = performance.now();
    const currentGain = this.duckingGainAt(now);
    const targetGain = Math.max(0, Math.min(1, gain));
    const duration = Number.isFinite(rampMs) ? Math.max(0, rampMs) : 0;

    this.duckingRampStartGain = currentGain;
    this.duckingTargetGain = targetGain;
    this.duckingRampStartedAt = now;
    this.duckingRampDurationMs =
      duration > 0 && currentGain !== targetGain ? duration : 0;
  }
  getDuckingGain(): number { return this.duckingGainAt(performance.now()); }
  getState(): PlayerState { return this.state; }
  /** Changes on stop or a new play/seek, so asynchronous recovery can be fenced. */
  getPlaybackSessionId(): number { return this.sessionId; }
  // True only while attached to an external (Spotify sidecar) PCM stream. Used
  // by the orchestrator to decide whether to re-attach: stop() detaches (sets
  // externalMode=false) so this is false after any player.stop().
  isExternalActive(): boolean { return this.externalMode; }
}
