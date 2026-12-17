import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const manifest = require.resolve("@honeybbq/teamspeak/package.json");
const sdk = dirname(manifest);
const version = JSON.parse(readFileSync(manifest, "utf8")).version;
if (version !== "1.0.0-beta.31") {
  throw new Error(`Encrypted voice patch requires TeamSpeak SDK 1.0.0-beta.31, found ${version}`);
}

const sha256 = (content) => createHash("sha256").update(content).digest("hex");
const clientPath = "dist/client/client.js";
const handlerPath = "dist/client/transport/handler.js";

// Pinned SDK JavaScript only. The encrypted path uses the original session
// key, packet identity, header and authentication code in #sendPacketRaw.
const patches = [
  {
    path: handlerPath,
    original: "56b148a7285bcad26322e8989be94bae041ee9a4fb8d28972c76441f7c1c537d",
    patched: "7e0c4df602aabcfdf2b3de9a174db3296ee286463507f94293075bdb1ee14ebf",
    update: source => source.replace(
      "    sendVoicePacket(data, codec) {",
      "    get supportsEncryptedVoice() { return true; }\n    sendVoicePacket(data, codec, encrypted = false) {",
    ).replace(
      `        this.#packetCounter[PacketType.Voice] = (pID + 1) & 0xffff;
        if (this.#packetCounter[PacketType.Voice] === 0) {
            this.#generationCounter[PacketType.Voice]++;
        }
        const payloadLen`,
      "        const payloadLen",
    ).replace(
      "        voicePayload.set(data, VOICE_HEADER_SIZE);\n        const p = {",
      `        voicePayload.set(data, VOICE_HEADER_SIZE);
        if (encrypted) {
            if (!this.#crypt.cryptoInitComplete) throw new NotConnectedError();
            this.#sendPacketRaw(PacketType.Voice, voicePayload, 0, false);
            return;
        }
        this.#packetCounter[PacketType.Voice] = (pID + 1) & 0xffff;
        if (this.#packetCounter[PacketType.Voice] === 0) {
            this.#generationCounter[PacketType.Voice]++;
        }
        const p = {`,
    ),
  },
  {
    path: clientPath,
    original: "a30b2b3dcc9ce337135a4e73e8941dc8e62314306a47987615270147cbab244c",
    patched: "8406b254c9891055ab96ad8350324ba038f33fac9dd71db64b904ad9c23cb097",
    update: source => source.replace(
      `    sendVoice(data, codec, options) {
        // Reserved: VoiceOptions has no fields to read yet.
        void options;
        if (!this.#canSend(false))
            throw new NotConnectedError();
        this.#handler.sendVoicePacket(data, codec);
    }`,
      `    get supportsEncryptedVoice() { return this.#handler.supportsEncryptedVoice === true; }
    sendVoice(data, codec, options) {
        if (!this.#canSend(false))
            throw new NotConnectedError();
        if (options?.encrypted === true && !this.supportsEncryptedVoice)
            throw new Error("Encrypted voice transport is unavailable");
        this.#handler.sendVoicePacket(data, codec, options?.encrypted === true);
    }`,
    ),
  },
];

// Validate both inputs before writing either file. Reapplying the patch is safe.
const changes = patches.flatMap(patch => {
  const path = join(sdk, patch.path);
  const original = readFileSync(path, "utf8");
  const digest = sha256(original);
  if (digest === patch.patched) return [];
  if (digest !== patch.original) throw new Error(`Unrecognized TeamSpeak SDK file: ${patch.path}`);
  const changed = patch.update(original);
  if (sha256(changed) !== patch.patched) throw new Error(`Unexpected patched SDK file: ${patch.path} ${sha256(changed)}`);
  return [{ path, changed }];
});
for (const { path, changed } of changes) writeFileSync(path, changed);
console.log(changes.length ? "TeamSpeak encrypted voice support installed" : "TeamSpeak encrypted voice support already installed");
