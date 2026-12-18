import {
  BufferJSON,
  initAuthCreds,
  makeCacheableSignalKeyStore,
  type AuthenticationCreds,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore,
} from "@whiskeysockets/baileys";

export interface AuthStatePersister {
  loadCreds(): Promise<AuthenticationCreds | null>;
  saveCreds(creds: AuthenticationCreds): Promise<void>;
  clearCreds(): Promise<void>;
  getKeys<T extends keyof SignalDataTypeMap>(
    type: T,
    ids: string[]
  ): Promise<Record<string, SignalDataTypeMap[T]>>;
  setKeys(data: SignalDataSet): Promise<void>;
  listKeyIds<T extends keyof SignalDataTypeMap>(type: T): Promise<string[]>;
  listKeys<T extends keyof SignalDataTypeMap>(
    type: T
  ): Promise<Array<readonly [string, SignalDataTypeMap[T]]>>;
  clearKeys(): Promise<void>;
}

export type ManagedAuthState = {
  creds: AuthenticationCreds;
  keys: SignalKeyStore;
  saveCreds(): Promise<void>;
  clearSession(): Promise<void>;
};

export async function createAuthState(
  persister: AuthStatePersister
): Promise<ManagedAuthState> {
  const creds = (await persister.loadCreds()) ?? initAuthCreds();

  const store: SignalKeyStore = {
    async get(type, ids) {
      return persister.getKeys(type, ids);
    },
    async set(data) {
      await persister.setKeys(data);
    },
    async clear() {
      await persister.clearKeys();
    },
    async *listIds(type) {
      for (const id of await persister.listKeyIds(type)) yield id;
    },
    async *list(type) {
      for (const [id, value] of await persister.listKeys(type)) {
        yield [id, value] as const;
      }
    },
  };

  return {
    creds,
    keys: makeCacheableSignalKeyStore(store),
    async saveCreds() {
      await persister.saveCreds(creds);
    },
    async clearSession() {
      Object.assign(creds, initAuthCreds());
      await persister.clearKeys();
      await persister.clearCreds();
    },
  };
}

export function serializeKeyValue(value: unknown): string {
  return JSON.stringify(value, BufferJSON.replacer);
}

export function deserializeKeyValue<T>(value: string): T {
  return JSON.parse(value, (key, entry: unknown) => {
    if (
      entry !== null &&
      typeof entry === "object" &&
      "type" in entry &&
      entry.type === "Buffer" &&
      "data" in entry &&
      Array.isArray(entry.data) &&
      entry.data.every(
        (byte) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255
      )
    ) {
      return Buffer.from(entry.data);
    }
    return BufferJSON.reviver(key, entry);
  }) as T;
}
