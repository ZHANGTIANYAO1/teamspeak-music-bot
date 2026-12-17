import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Codec } from "@honeybbq/teamspeak";
import { Client, generateIdentitySync } from "@honeybbq/teamspeak/client";

const require = createRequire(import.meta.url);
const sdk = dirname(require.resolve("@honeybbq/teamspeak/package.json"));
const importSdk = (path) => import(pathToFileURL(join(sdk, "dist", "client", path)));
const { clientInternals } = await importSdk("client.js");
const { EAX } = await importSdk("crypto/eax.js");
const { PacketFlags, PacketType, parseC2SHeader } = await importSdk("transport/packet.js");
const withEncryption = process.argv.includes("--patched");
const frame = Uint8Array.of(0xf8, 0xff, 0xfe);
const clientId = 42;

class WireCapture extends EventEmitter {
  packets = [];
  onReady;

  connect(_port, _address, ready) {
    ready();
    this.onReady();
  }

  send(data, callback) {
    this.packets.push(Buffer.from(data));
    callback(null);
  }

  close() {}
}

test("SDK sends standard voice datagrams, with session encryption only on request", async (t) => {
  const wire = new WireCapture();
  const client = new Client(generateIdentitySync(0), "127.0.0.1:9987", "Voice fixture", {
    resolver: { resolve: async () => [] },
    socketFactory: () => wire,
  });
  const internals = clientInternals(client);
  t.after(() => internals.handler.close());
  assert.equal(client.supportsEncryptedVoice === true, withEncryption);

  wire.onReady = () => {
    internals.handler.setClientID(clientId);
    internals.clid = clientId;
    internals.markConnected();
  };
  await client.connect({ signal: AbortSignal.timeout(2000) });
  const crypt = internals.crypt;
  const voicePackets = () => wire.packets.filter(packet => (packet[12] & 0x0f) === PacketType.Voice);
  if (withEncryption) {
    assert.throws(() => client.sendVoice(frame, Codec.OpusMusic, { encrypted: true }), { name: "NotConnectedError" });
    assert.equal(voicePackets().length, 0);
  }
  crypt.setSharedSecret(new Uint8Array(10).fill(3), new Uint8Array(20).fill(7), new Uint8Array(32).fill(11));

  client.sendVoice(frame, Codec.OpusMusic);
  client.sendVoice(frame, Codec.OpusMusic, { encrypted: withEncryption });
  client.sendVoice(frame, Codec.OpusMusic);
  assert.equal(voicePackets().length, 3);
  for (const [id, packet] of voicePackets().entries()) {
    const tag = packet.subarray(0, 8);
    const header = packet.subarray(8, 13);
    const payload = packet.subarray(13);
    const encrypted = withEncryption && id === 1;
    assert.deepEqual(parseC2SHeader(header), {
      id,
      clientID: clientId,
      typeFlagged: PacketType.Voice | (encrypted ? 0 : PacketFlags.Unencrypted),
    });
    const expected = Buffer.from([0, id, Codec.OpusMusic, ...frame]);
    if (encrypted) {
      assert.notDeepEqual(payload, expected);
      const [key, nonce] = crypt.getKeyNonce(false, id, 0, PacketType.Voice, false);
      assert.deepEqual(new EAX(key).decrypt(nonce, header, payload, tag), expected);
    } else {
      assert.deepEqual(tag, Buffer.from(crypt.fakeSignature));
      assert.deepEqual(payload, expected);
    }
  }
});
