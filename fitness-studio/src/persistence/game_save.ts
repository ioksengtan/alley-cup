import { hashString } from '../core/rng';
import { suggestSchedule } from '../domain/booking';
import { economy, SHOP_CODE } from '../domain/content';
import { activeCoachIds } from '../domain/schedule';
import { usableCash } from '../domain/members';
import type { GameState, HiredCoach, Money } from '../domain/types';
import type { SaveStore } from './save_store';

export const SAVE_KEY = `${SHOP_CODE}.save.v1`;
export const BACKUP_KEY = `${SHOP_CODE}.save.v1.bak`;
export const SCHEMA_VERSION = 6 as const;

/** 開店模擬器系列共通的店況摘要：別家店不用懂這家店的規則，也讀得出經營狀況。 */
export interface ShopSummary { day: number; cash: Money; usableCash: Money; reputation: number; avgProfit7: Money }

/**
 * 外層格式跟《巷口一杯》一樣（schemaVersion、contentVersion、stage、state、checksum），
 * 多了 shop（哪一種店）、priceBasis（哪一版物價）、summary（店況摘要）。
 */
export interface SaveEnvelope {
  shop: string;
  schemaVersion: number;
  contentVersion: string;
  priceBasis: string;
  stage: 'PLAN' | 'OPENING';
  summary: ShopSummary;
  state: GameState;
  checksum?: string;
}
export type LoadResult =
  | { ok: true; save: SaveEnvelope; fromBackup: boolean; /** 從舊版升上來時，要告訴玩家的話。 */ upgraded?: string }
  | { ok: false; reason: 'empty' | 'corrupt' | 'too_new' | 'other_shop' };

const checksum = (env: Omit<SaveEnvelope, 'checksum'>): string => hashString(JSON.stringify(env)).toString(16);

export function summaryOf(s: GameState): ShopSummary {
  const last = s.reports.slice(-7);
  return {
    day: s.day, cash: s.cash, usableCash: usableCash(s), reputation: s.reputation,
    avgProfit7: last.length ? Math.round(last.reduce((a, r) => a + r.profit, 0) / last.length) : 0,
  };
}

export function writeSave(store: SaveStore, stage: SaveEnvelope['stage'], state: GameState): { ok: boolean; error?: string } {
  try {
    const env = { shop: SHOP_CODE, schemaVersion: SCHEMA_VERSION, contentVersion: state.contentVersion, priceBasis: state.priceBasis, stage, summary: summaryOf(state), state };
    const prev = store.get(SAVE_KEY);
    const text = JSON.stringify({ ...env, checksum: checksum(env) });
    if (prev) store.set(BACKUP_KEY, prev);
    store.set(SAVE_KEY, text);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 舊存檔補成新格式：第 1 版只有一位教練（coach）、一個架子。 */
function upgrade(env: SaveEnvelope): SaveEnvelope {
  if (env.schemaVersion >= 2) return env;
  const { coach, ...rest } = env.state as unknown as Omit<GameState, 'coaches' | 'racks' | 'setup'> & { coach: HiredCoach | null };
  return { ...env, schemaVersion: 2, state: { ...rest, schemaVersion: 6, coaches: coach ? [coach] : [], racks: 1, setup: [] } };
}

const DUO_NOTE = `團課改成一班最多 ${economy.groupMax} 人，課表已經幫你重排一次。舊的堂數卡堂數不變，照原來的價錢上完。`;
/** 第 3 版：團課從六個人改成最多兩個人，每人收費也跟著改。會員、堂數和欠課都不動。 */
const OLD_GROUP_PRICE = 400;
function duoUpgrade(env: SaveEnvelope): SaveEnvelope {
  const r = economy.price.GROUP;
  const old = env.state.plan.prices.GROUP;
  // 玩家調過價的話，照同樣的比例換算
  const price = Math.max(r.min, Math.min(r.max, Math.round(((old / OLD_GROUP_PRICE) * r.base) / r.step) * r.step));
  const state: GameState = {
    ...env.state,
    plan: { ...env.state.plan, prices: { ...env.state.plan.prices, GROUP: price } },
    // 位子變少不是會員的錯，約不到的次數重新算
    members: env.state.members.map((m) => (m.kind === 'GROUP' ? { ...m, missStreak: 0 } : m)),
  };
  // 舊課表是照一班六個人排的，照新的人數重排一次
  state.plan.schedule = { ...state.plan.schedule, ...suggestSchedule(state, activeCoachIds(state), state.day) };
  return { ...env, state };
}

/**
 * 第 4 版：開局就有兩座深蹲架，成本記在開店投入。
 * 沒買過的補上第二座，現金不扣。花 80,000 買過第二座的，這筆改記在開店投入，所以退回現金，不會付兩次。
 */
function rackUpgrade(env: SaveEnvelope): { env: SaveEnvelope; refund: Money } {
  const { purchases = [], ...rest } = env.state as GameState & { purchases?: { amount: Money }[] };
  const refund = purchases.reduce((a, p) => a + p.amount, 0);
  const reports = rest.reports.map((r) => { const { equip: _, ...x } = r as typeof r & { equip?: Money }; return x; });
  return { env: { ...env, state: { ...rest, cash: rest.cash + refund, racks: economy.space.RACK, reports } }, refund };
}
/** 第 6 版：一對一的卡從 10 堂一種變成 10、20、30 堂三種。手上的卡不動，照原價上完；玩家調過價的話，照同樣的比例換算。 */
const OLD_PT = { single: 1500, card: 1350 };
const CARDS_NOTE = '一對一的堂數卡改成 10、20、30 堂三種，價錢也換成新的，可以在「經營」調整。會員手上的卡堂數不變，照原來的價錢上完。';
function cardsUpgrade(env: SaveEnvelope): SaveEnvelope {
  const r = economy.price.PT;
  const p = env.state.plan.prices;
  const fit = (base: Money, ratio: number): Money => Math.max(r.min, Math.min(r.max, Math.round((base * ratio) / r.step) * r.step));
  const card = (Math.round((p.PT * (1 - p.discount)) / 10) * 10) / OLD_PT.card;
  const ptCards = economy.ptCards.map((c) => fit(c.price, card));
  const PT = Math.max(ptCards[0]!, fit(r.base, p.PT / OLD_PT.single));
  return { ...env, state: { ...env.state, plan: { ...env.state.plan, prices: { ...p, PT, ptCards } } } };
}
/** 舊存檔一步一步補成現在的格式，順便準備要告訴玩家的話。 */
function migrate(env: SaveEnvelope): { save: SaveEnvelope; note?: string } {
  const from = env.schemaVersion;
  // 開店投入跟著 economy.json 走：之後加器材，舊存檔讀進來就是新的總額
  if (from >= SCHEMA_VERSION) return { save: { ...env, state: { ...env.state, setup: structuredClone(economy.setup) } } };
  const finish = (e: SaveEnvelope): SaveEnvelope => ({ ...e, schemaVersion: SCHEMA_VERSION, state: { ...e.state, schemaVersion: SCHEMA_VERSION, setup: structuredClone(economy.setup) } });
  if (from === 5) return { save: finish(cardsUpgrade(env)), note: CARDS_NOTE };
  const { env: racked, refund } = from < 4 ? rackUpgrade(upgrade(env)) : { env, refund: 0 };
  const duo = cardsUpgrade(from < 3 ? duoUpgrade(racked) : racked);
  // 第 5 版：開店投入記全部器材。這是開店前就付的錢，現金不動
  const save = finish(duo);
  const note = `${from < 4 ? '現在開店就有兩座深蹲架。' : ''}「經營」的開店投入改成記全部器材和設備，現金不受影響。${refund ? `你之前買第二座的 $${refund.toLocaleString('en-US')} 退回現金了。` : ''}`;
  return { save, note: (from < 3 ? DUO_NOTE : '') + CARDS_NOTE + note };
}

function parse(text: string | null): LoadResult {
  if (!text) return { ok: false, reason: 'empty' };
  try {
    const env = JSON.parse(text) as SaveEnvelope;
    if (!env || typeof env.schemaVersion !== 'number') return { ok: false, reason: 'corrupt' };
    if (env.shop !== SHOP_CODE) return { ok: false, reason: 'other_shop' };
    if (env.schemaVersion > SCHEMA_VERSION) return { ok: false, reason: 'too_new' };
    const { checksum: sum, ...rest } = env;
    if (sum !== checksum(rest) || !Array.isArray(env.state?.members)) return { ok: false, reason: 'corrupt' };
    const { save, note } = migrate(env);
    return { ok: true, save, fromBackup: false, ...(note ? { upgraded: note } : {}) };
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
}
export function readSave(store: SaveStore): LoadResult {
  const main = parse(store.get(SAVE_KEY));
  if (main.ok || main.reason === 'empty' || main.reason === 'too_new') return main;
  const bak = parse(store.get(BACKUP_KEY));
  return bak.ok ? { ...bak, fromBackup: true } : main;
}
export function clearSave(store: SaveStore): void { store.remove(SAVE_KEY); store.remove(BACKUP_KEY); }
/** 匯出是純文字 JSON；匯入只解析，不執行任何內容。 */
export const exportSave = (store: SaveStore): string | null => store.get(SAVE_KEY);
export function importSave(store: SaveStore, text: string): LoadResult {
  const res = parse(text.trim());
  if (res.ok) store.set(SAVE_KEY, text.trim());
  return res;
}
