import type { Content } from '../domain/content';
import { applyPlan, checkPlan, defaultPlan, needsRescue } from '../domain/daily_plan';
import { guestsLost, reportClerks } from '../domain/report';
import type { DayPlan, DayReport, GameState } from '../domain/types';
import { readSave, writeSave, type SaveEnvelope } from '../persistence/game_save';
import { migratePrices } from '../persistence/price_migration';
import type { SaveStore } from '../persistence/save_store';
import { DaySim } from './simulation';

export function newGameState(content: Content, seed: string): GameState {
  return {
    schemaVersion: 1,
    contentVersion: content.version,
    priceBasis: content.economy.priceBasis,
    gameSeed: seed,
    day: 1,
    cash: content.economy.startingCash,
    reputation: content.economy.startingReputation,
    lots: [],
    lattePrice: content.recipes.DR02.basePrice,
    tutorialDone: false,
    nextLotSeq: 0,
    reports: {},
    lastPlan: null,
    upgrades: [],
    ad: null,
    adBought: {},
    history: [],
  };
}

/** 0.7.0 以前的存檔沒有經營欄位；補上空的，並用留著的日報補出逐日紀錄。 */
function withHistory(state: GameState): GameState {
  if (state.history) return state;
  const history = Object.values(state.reports)
    .filter((r) => r.dayScale !== undefined)
    .sort((a, b) => a.day - b.day)
    .map((r) => ({
      day: r.day,
      revenue: r.revenue,
      profit: r.profit,
      cash: r.cashEnd,
      star: r.scoreToday,
      rep: r.reputationAfter,
      guests: r.metrics.candidates - r.metrics.lost.price_rejected,
      lost: guestsLost(r.metrics),
      clerks: reportClerks(r).length,
      invest: 0,
    }));
  return { ...state, upgrades: state.upgrades ?? [], ad: state.ad ?? null, adBought: state.adBought ?? {}, history };
}

/**
 * 跨日流程：PLAN（打烊經營）→ 確認 → 營業（DaySim）→ 結算 → 下一天 PLAN。
 * 只有「確認計畫」與「結算」兩個存檔點；營業途中關閉會回到當天開店前。
 */
export class GameSession {
  state: GameState;
  stage: 'PLAN' | 'SERVICE' | 'REPORT';
  draft: DayPlan;
  sim: DaySim | null = null;
  lastReport: DayReport | null = null;
  lastPlayed: SaveEnvelope['lastPlayed'] = null;
  saveError: string | null = null;
  private openingPlan: DayPlan | null = null;

  constructor(
    readonly content: Content,
    readonly store: SaveStore,
    seed: string,
  ) {
    this.state = newGameState(content, seed);
    this.stage = 'PLAN';
    this.draft = defaultPlan(content, this.state);
  }

  static resume(content: Content, store: SaveStore, fallbackSeed: string): { session: GameSession; resumed: boolean; note: string | null } {
    const s = new GameSession(content, store, fallbackSeed);
    const res = readSave(store);
    if (!res.ok) {
      const note = res.reason === 'corrupt' ? '存檔損毀，已開新遊戲' : res.reason === 'too_new' ? '存檔版本比遊戲新，沒有讀取' : null;
      return { session: s, resumed: false, note };
    }
    const { save, changed } = migratePrices(content, res.save);
    const priceNote = changed ? `金額改成整天結算（台灣物價），這份存檔的現金已照比例換算成 $${save.state.cash.toLocaleString('zh-TW')}。` : '';
    s.lastPlayed = save.lastPlayed;
    s.state = withHistory(save.state);
    if (save.stage === 'OPENING' && save.plan && save.lastPlayed) {
      // 營業途中重新整理：回到該天確認計畫後的開店前狀態，重開營業。
      s.openingPlan = save.plan;
      s.stage = 'PLAN';
      s.draft = save.plan;
      s.startDay();
      return { session: s, resumed: true, note: (res.fromBackup ? '主存檔有問題，已讀取備份；' : '') + priceNote + '未結算的營業已重新開始' };
    }
    s.stage = 'PLAN';
    s.draft = defaultPlan(content, s.state);
    const prev = s.state.reports[s.state.day - 1];
    s.lastReport = prev ?? null;
    return { session: s, resumed: true, note: [res.fromBackup ? '主存檔有問題，已讀取備份。' : '', priceNote].join('') || null };
  }

  get canRescue(): boolean {
    return needsRescue(this.content, this.state);
  }

  /** 確認明日計畫：一次提交並存檔，然後開店。 */
  confirmPlan(plan: DayPlan): { ok: true } | { ok: false; reason: string } {
    const check = checkPlan(this.content, this.state, plan);
    if (!check.ok) return check;
    const prePlan = structuredClone(this.state);
    const applied = applyPlan(this.content, this.state, plan);
    if (!applied.ok) return applied;
    this.lastPlayed = { day: this.state.day, prePlan, plan: structuredClone(plan) };
    this.state = applied.state;
    this.openingPlan = structuredClone(plan);
    this.persist('OPENING');
    this.startDay();
    return { ok: true };
  }

  private startDay(): void {
    const plan = this.openingPlan!;
    this.sim = new DaySim(this.content, this.state, plan, { tutorial: !this.state.tutorialDone && this.state.day === 1 });
    this.stage = 'SERVICE';
  }

  /** 營業結束：寫入唯一的日結算（重玩同一天時覆蓋）。 */
  commitDay(): DayReport {
    const sim = this.sim;
    if (!sim || sim.phase !== 'DONE' || !sim.result || !sim.report) throw new Error('day not finished');
    this.state = sim.result;
    this.lastReport = sim.report;
    this.stage = 'REPORT';
    this.draft = defaultPlan(this.content, this.state);
    this.persist('PLAN');
    return sim.report;
  }

  goToPlan(): void {
    this.stage = 'PLAN';
    this.sim = null;
    this.draft = defaultPlan(this.content, this.state);
  }

  /** 重玩最新一天：回到那天打烊經營頁（同 seed），可改決策再開店。 */
  replayLatest(): boolean {
    if (!this.lastPlayed) return false;
    this.state = structuredClone(this.lastPlayed.prePlan);
    this.draft = structuredClone(this.lastPlayed.plan);
    this.sim = null;
    this.stage = 'PLAN';
    this.lastReport = this.state.reports[this.state.day - 1] ?? null;
    this.persist('PLAN');
    return true;
  }

  private persist(stage: 'PLAN' | 'OPENING'): void {
    const res = writeSave(this.store, {
      schemaVersion: 1,
      contentVersion: this.content.version,
      stage,
      state: this.state,
      plan: stage === 'OPENING' ? this.openingPlan : null,
      lastPlayed: this.lastPlayed,
    });
    this.saveError = res.ok ? null : res.error ?? 'unknown';
  }
}
