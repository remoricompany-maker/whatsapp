import assert from "node:assert/strict";
import { test } from "node:test";
import {
  initAuthCreds,
  type AuthenticationCreds,
} from "@whiskeysockets/baileys";
import {
  createAuthState,
  deserializeKeyValue,
  serializeKeyValue,
  type AuthStatePersister,
} from "./auth-state.js";

class FakeAuthPersister implements AuthStatePersister {
  creds: unknown = null;
  keys = new Map<string, Map<string, unknown>>();

  async loadCreds(): Promise<any> {
    return this.creds;
  }
  async saveCreds(creds: any): Promise<void> {
    this.creds = JSON.parse(JSON.stringify(creds));
  }
  async clearCreds(): Promise<void> {
    this.creds = null;
  }
  async getKeys(type: string, ids: string[]): Promise<any> {
    const records = this.keys.get(type) ?? new Map();
    const output: Record<string, unknown> = {};
    for (const id of ids) {
      if (records.has(id)) output[id] = records.get(id);
    }
    return output;
  }
  async setKeys(data: any): Promise<void> {
    for (const [type, records] of Object.entries(data)) {
      const bucket = this.keys.get(type as string) ?? new Map();
      for (const [id, value] of Object.entries(records as Record<string, unknown>)) {
        if (value === null) bucket.delete(id);
        else bucket.set(id, value);
      }
      this.keys.set(type as string, bucket);
    }
  }
  async listKeyIds(type: string): Promise<string[]> {
    return [...(this.keys.get(type)?.keys() ?? [])];
  }
  async listKeys(type: string): Promise<any> {
    return [...(this.keys.get(type)?.entries() ?? [])].map(([id, value]) => [id, value] as const);
  }
  async clearKeys(): Promise<void> {
    this.keys.clear();
  }
}

test("auth state persists credentials and signal keys", async () => {
  const persister = new FakeAuthPersister();
  const state = await createAuthState(persister);

  assert.equal(state.creds.me, undefined);
  const secret = new Uint8Array([1, 2, 3]);
  await state.keys.set({ session: { "jid@example.com": secret } } as any);
  const loaded = await state.keys.get("session", ["jid@example.com"]);
  assert.deepEqual(loaded["jid@example.com"], secret);

  const ids: string[] = [];
  for await (const id of state.keys.listIds!("session")) ids.push(id);
  assert.deepEqual(ids, ["jid@example.com"]);

  Object.assign(state.creds, initAuthCreds(), { registrationId: 42 });
  await state.saveCreds();
  assert.equal((persister.creds as { registrationId?: number }).registrationId, 42);

  await state.clearSession();
  assert.equal(persister.creds, null);
  assert.equal(persister.keys.size, 0);
});

test("signal values round-trip through BufferJSON", () => {
  const value = { bytes: new Uint8Array([4, 5, 6]) };
  const restored = deserializeKeyValue<typeof value>(serializeKeyValue(value));
  assert.deepEqual(restored.bytes, Buffer.from(value.bytes));
});

test("restores legacy credential Buffers and preserves private key bytes", () => {
  const creds = initAuthCreds();
  const legacyJson = JSON.stringify(creds);
  const restoredLegacy = deserializeKeyValue<AuthenticationCreds>(legacyJson);
  const restoredCurrent = deserializeKeyValue<AuthenticationCreds>(
    serializeKeyValue(creds)
  );

  for (const restored of [restoredLegacy, restoredCurrent]) {
    assert.equal(Buffer.isBuffer(restored.noiseKey.private), true);
    assert.equal(restored.noiseKey.private.length, 32);
    assert.deepEqual(restored.noiseKey.private, creds.noiseKey.private);
    assert.equal(restored.signedIdentityKey.private.length, 32);
  }
});
