import { hashString } from '../core/rng';
import type { DayPlan, GameState } from '../domain/types';
import type { SaveStore } from './save_store';

export const SAVE_KEY = 'alley-cup.save.v1';
export const BACKUP_KEY = 'alley-cup.save.v1.bak';
export const SCHEMA_VERSION = 1;

/**
 * 單槽存檔。整份快照一次寫入（單一 key + 校驗碼），不會出現「現金改了、日期沒改」的一半提交。
 *  - state：目前所在的階段狀態（PLAN：準備第 state.day 天；OPENING：已確認計畫、尚未結算）
 *  - lastPlayed：最近一天的開店前狀態，供「重玩最新一天」覆蓋結算。
 */
export interface SaveEnvelope {
  schemaVersion: number;
  contentVersion: string;
  stage: 'PLAN' | 'OPENING';
  state: GameState;
  plan: DayPlan | null;
  lastPlayed: { day: number; prePlan: GameState; plan: DayPlan } | null;
  checksum?: string;
}

function checksum(env: Omit<SaveEnvelope, 'checksum'>): string {
  return hashString(JSON.stringify(env)).toString(16);
}

export type LoadResult =
  | { ok: true; save: SaveEnvelope; fromBackup: boolean }
  | { ok: false; reason: 'empty' | 'corrupt' | 'too_new' };

export function writeSave(store: SaveStore, env: Omit<SaveEnvelope, 'checksum'>): { ok: boolean; error?: string } {
  try {
    const prev = store.get(SAVE_KEY);
    const body: SaveEnvelope = { ...env, checksum: checksum(env) };
    const text = JSON.stringify(body);
    if (prev) store.set(BACKUP_KEY, prev);
    store.set(SAVE_KEY, text);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function parse(text: string | null): LoadResult {
  if (!text) return { ok: false, reason: 'empty' };
  try {
    const env = JSON.parse(text) as SaveEnvelope;
    if (typeof env.schemaVersion !== 'number') return { ok: false, reason: 'corrupt' };
    if (env.schemaVersion > SCHEMA_VERSION) return { ok: false, reason: 'too_new' };
    const { checksum: sum, ...rest } = env;
    if (sum !== checksum(rest)) return { ok: false, reason: 'corrupt' };
    return { ok: true, save: env, fromBackup: false };
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
}

export function readSave(store: SaveStore): LoadResult {
  const main = parse(store.get(SAVE_KEY));
  if (main.ok || main.reason === 'empty' || main.reason === 'too_new') return main;
  const bak = parse(store.get(BACKUP_KEY));
  if (bak.ok) return { ...bak, fromBackup: true };
  return main;
}

export function clearSave(store: SaveStore): void {
  store.remove(SAVE_KEY);
  store.remove(BACKUP_KEY);
}

/** 匯出備份（純 JSON，匯入時不執行任何內容）。 */
export function exportSave(store: SaveStore): string | null {
  return store.get(SAVE_KEY);
}

export function importSave(store: SaveStore, text: string): LoadResult {
  const res = parse(text);
  if (res.ok) store.set(SAVE_KEY, text);
  return res;
}
