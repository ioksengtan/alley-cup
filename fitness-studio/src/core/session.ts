import { coachDef, CONTENT_VERSION, economy } from '../domain/content';
import { startingMembers } from '../domain/members';
import { suggestSchedule } from '../domain/booking';
import { activeCoachIds, canAfford, checkPlan, HIRED_DEFAULT, OWNER_DEFAULT } from '../domain/schedule';
import type { DayPlan, DayReport, GameState, PayMode } from '../domain/types';
import { readSave, writeSave, type SaveEnvelope } from '../persistence/game_save';
import type { SaveStore } from '../persistence/save_store';
import { StudioSim } from './simulation';

export function newGameState(seed: string): GameState {
  const prices = { PT: economy.price.PT.base, GROUP: economy.price.GROUP.base, ptCards: economy.ptCards.map((c) => c.price), discount: economy.defaultDiscount };
  const st = startingMembers(seed, prices);
  return {
    schemaVersion: 6, contentVersion: CONTENT_VERSION, priceBasis: economy.priceBasis, gameSeed: seed,
    day: 1, cash: economy.startingCash, reputation: economy.startingReputation,
    members: st.members, coaches: [], racks: economy.space.RACK, setup: structuredClone(economy.setup),
    plan: { schedule: { OWNER: [...OWNER_DEFAULT] }, prices, acceptNew: true, ad: false },
    nextId: st.nextId, usedNames: st.names, founders: st.members.map((m) => m.id),
    totals: { joined: 0, left: 0, profit: 0, lessons: 0 }, reports: [], monthSeen: false, introSeen: false,
  };
}

/** 跨日流程，跟《巷口一杯》一樣：PLAN（安排）→ SERVICE（營業）→ REPORT（結算）→ 下一天 PLAN。 */
export class GameSession {
  state: GameState;
  stage: 'PLAN' | 'SERVICE' | 'REPORT' = 'PLAN';
  sim: StudioSim | null = null;
  lastReport: DayReport | null = null;
  saveError: string | null = null;
  autoSchedule = false;

  constructor(readonly store: SaveStore, seed: string) { this.state = newGameState(seed); }

  static resume(store: SaveStore, fallbackSeed: string): { session: GameSession; resumed: boolean; note: string | null } {
    const s = new GameSession(store, fallbackSeed);
    const res = readSave(store);
    if (!res.ok) {
      const note = res.reason === 'corrupt' ? '存檔損毀，已開新的工作室' : res.reason === 'too_new' ? '存檔版本比遊戲新，沒有讀取' : null;
      return { session: s, resumed: false, note };
    }
    s.load(res.save);
    return { session: s, resumed: true, note: res.fromBackup ? '主存檔有問題，已讀取備份。' : res.upgraded ? res.upgraded : res.save.stage === 'OPENING' ? '還沒打烊的那天會重新開始。' : null };
  }
  load(save: SaveEnvelope): void {
    this.state = save.state;
    this.stage = 'PLAN';
    this.sim = null;
    this.lastReport = save.state.reports[save.state.reports.length - 1] ?? null;
  }

  setPlan(plan: DayPlan): void { this.state.plan = plan; this.persist('PLAN'); }
  suggest(): void {
    this.setPlan({ ...this.state.plan, schedule: { ...this.state.plan.schedule, ...suggestSchedule(this.state, activeCoachIds(this.state), this.state.day) } });
  }

  hire(id: string, pay: PayMode): string | null {
    const s = this.state;
    if (s.coaches.some((c) => c.id === id)) return null;
    if (s.coaches.length >= economy.coach.maxHired) return `最多請 ${economy.coach.maxHired} 位教練`;
    const list = [...s.coaches, { id, pay, sinceDay: s.day, payChangedDay: s.day }];
    if (!canAfford(s, list, s.plan.ad)) return '可動用現金不夠付明天的固定費和薪水';
    coachDef(id);
    const row = s.plan.schedule[id] ?? [...HIRED_DEFAULT];
    // 新教練的課表不能跟已經開的團課撞在一起
    const others = activeCoachIds(s).map((o) => s.plan.schedule[o]!);
    s.plan.schedule[id] = row.map((k, i) => (k === 'GROUP' && others.some((o) => o[i] === 'GROUP') ? 'PT' : k));
    s.coaches = list;
    this.persist('PLAN');
    return null;
  }
  contractLeft(id: string): number { const c = this.state.coaches.find((x) => x.id === id); return c ? Math.max(0, c.payChangedDay + economy.coach.contractDays - this.state.day) : 0; }
  setPay(id: string, pay: PayMode): string | null {
    const s = this.state;
    const c = s.coaches.find((x) => x.id === id);
    if (!c || c.pay === pay) return null;
    const left = this.contractLeft(id);
    if (left > 0) return `剛談好的薪水要維持 ${economy.coach.contractDays} 天，再 ${left} 天可以改`;
    const list = s.coaches.map((x) => (x.id === id ? { ...x, pay, payChangedDay: s.day } : x));
    if (!canAfford(s, list, s.plan.ad)) return '可動用現金不夠付底薪';
    s.coaches = list;
    this.persist('PLAN');
    return null;
  }
  dismiss(id: string): string | null {
    const s = this.state;
    if (!s.coaches.some((c) => c.id === id)) return null;
    const left = this.contractLeft(id);
    if (left > 0) return `合約還有 ${left} 天`;
    s.coaches = s.coaches.filter((c) => c.id !== id);
    this.persist('PLAN');
    return null;
  }

  startDay(): string | null {
    const err = checkPlan(this.state);
    if (err) return err;
    this.persist('OPENING');
    this.sim = new StudioSim(this.state);
    this.stage = 'SERVICE';
    return null;
  }
  commitDay(): DayReport {
    const sim = this.sim;
    if (!sim || sim.phase !== 'DONE' || !sim.result) throw new Error('day not finished');
    this.state = sim.result.state;
    this.lastReport = sim.result.report;
    this.stage = 'REPORT';
    this.persist('PLAN');
    return this.lastReport;
  }
  goToPlan(): void {
    this.stage = 'PLAN';
    this.sim = null;
    if (this.autoSchedule) this.suggest();
  }
  persist(stage: SaveEnvelope['stage']): void {
    const r = writeSave(this.store, stage, this.state);
    this.saveError = r.ok ? null : (r.error ?? '存檔失敗');
  }
}
