/** 存檔抽象層：domain 不直接碰 localStorage。 */
export interface SaveStore {
  readonly persistent: boolean;
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export class MemoryStore implements SaveStore {
  readonly persistent = false;
  private readonly map = new Map<string, string>();
  get(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.map.set(key, value);
  }
  remove(key: string): void {
    this.map.delete(key);
  }
}

export class LocalStorageStore implements SaveStore {
  readonly persistent = true;
  constructor(private readonly ls: Storage) {}
  get(key: string): string | null {
    return this.ls.getItem(key);
  }
  set(key: string, value: string): void {
    this.ls.setItem(key, value);
  }
  remove(key: string): void {
    this.ls.removeItem(key);
  }
}

/** 瀏覽器可用就用 localStorage；沙盒或隱私模式擋掉時退回記憶體（並提示未保存）。 */
export function detectStore(): SaveStore {
  try {
    const ls = globalThis.localStorage;
    const probe = '__upstairs_class_probe__';
    ls.setItem(probe, '1');
    ls.removeItem(probe);
    return new LocalStorageStore(ls);
  } catch {
    return new MemoryStore();
  }
}
