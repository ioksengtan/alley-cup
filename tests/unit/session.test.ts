import { describe, expect, it } from 'vitest';
import { GameSession } from '../../src/core/session';
import { replayDay } from '../../src/core/simulation';
import { makeBot } from '../../src/dev/bot';
import { inventoryValue } from '../../src/domain/inventory';
import { readSave, SAVE_KEY, writeSave } from '../../src/persistence/game_save';
import { makeLot } from '../../src/domain/inventory';
import { MemoryStore } from '../../src/persistence/save_store';
import { content, newSession, playDayWithBot } from '../helpers/fixtures';

function playToday(s: GameSession) {
  s.sim!.runUntilDone(20000, makeBot());
  return s.commitDay();
}

describe('P0-01 三天冒煙（模擬）', () => {
  it('連玩 3 天，每天都有有效結算，現金與庫存一致', () => {
    for (const seed of ['three-a', 'three-b', 'three-c']) {
      const s = newSession(seed);
      for (let d = 1; d <= 3; d++) {
        expect(s.state.day).toBe(d);
        const cashBefore = s.state.cash;
        const res = s.confirmPlan(s.draft);
        expect(res.ok).toBe(true);
        const purchase = cashBefore - s.state.cash;
        const rep = playToday(s);
        expect(rep.day).toBe(d);
        expect(rep.cashStart).toBe(cashBefore - purchase);
        expect(rep.cashEnd).toBe(s.state.cash);
        expect(s.state.lots.every((l) => l.qty > 0)).toBe(true);
        s.goToPlan();
      }
      expect(Object.keys(s.state.reports)).toEqual(['1', '2', '3']);
      expect(s.state.day).toBe(4);
    }
  });
});

describe('P0-08 存檔去重', () => {
  it('結算後重新讀檔 10 次，日數、現金、口碑、庫存不變', () => {
    const store = new MemoryStore();
    const s = newSession('save', store);
    s.confirmPlan(s.draft);
    playToday(s);
    const snap = JSON.stringify({ d: s.state.day, c: s.state.cash, r: s.state.reputation, l: s.state.lots });
    for (let i = 0; i < 10; i++) {
      const { session } = GameSession.resume(content, store, 'other');
      expect(JSON.stringify({ d: session.state.day, c: session.state.cash, r: session.state.reputation, l: session.state.lots })).toBe(snap);
    }
  });

  it('營業途中重新整理：回到當天開店前，不重複扣採購', () => {
    const store = new MemoryStore();
    const s = newSession('mid', store);
    s.confirmPlan(s.draft);
    const cashAfterPurchase = s.state.cash;
    for (let i = 0; i < 500; i++) s.sim!.step();
    const { session, note } = GameSession.resume(content, store, 'x');
    expect(note).toContain('重新開始');
    expect(session.stage).toBe('SERVICE');
    expect(session.state.cash).toBe(cashAfterPurchase);
    expect(session.sim!.tick).toBe(0);
  });

  it('重玩最新一天：覆蓋結算，不重複採購或收入', () => {
    const store = new MemoryStore();
    const s = newSession('replay', store);
    s.confirmPlan(s.draft);
    const first = playToday(s);
    const cashFirst = s.state.cash;
    expect(s.replayLatest()).toBe(true);
    expect(s.state.day).toBe(1);
    s.confirmPlan(s.draft);
    const second = playToday(s);
    expect(second.cashEnd).toBe(first.cashEnd);
    expect(s.state.cash).toBe(cashFirst);
    expect(Object.keys(s.state.reports)).toEqual(['1']);
    const saved = readSave(store);
    expect(saved.ok && saved.save.state.cash).toBe(cashFirst);
  });

  it('改變決策重玩同一天，結果可以不同、但帳仍平', () => {
    const s = newSession('replay2');
    s.confirmPlan(s.draft);
    playToday(s);
    s.replayLatest();
    const plan = { ...s.draft, purchase: { ...s.draft.purchase, FRESH_MILK: 0 } };
    s.confirmPlan(plan);
    const r = playToday(s);
    expect(r.cashEnd).toBe(r.cashStart + r.revenue - r.fixed);
  });

  it('存檔損毀時讀備份；都壞了就開新遊戲並提示', () => {
    const store = new MemoryStore();
    const s = newSession('corrupt', store);
    s.confirmPlan(s.draft);
    playToday(s);
    store.set(SAVE_KEY, '{"schemaVersion":1,"broken":');
    const res = GameSession.resume(content, store, 'x');
    expect(res.resumed).toBe(true);
    expect(res.note).toContain('備份');
  });
});

describe('P0-11 可重播', () => {
  it('同版本、同開店狀態 + 指令紀錄重播到結算，業績、庫存、口碑相同', () => {
    for (const seed of ['rp1', 'rp2', 'rp3']) {
      const sim = playDayWithBot(seed);
      const again = replayDay(content, sim.opening, sim.plan, sim.commandLog);
      const a = sim.report!;
      const b = again.report!;
      expect(b.revenue).toBe(a.revenue);
      expect(b.profit).toBe(a.profit);
      expect(b.reputationAfter).toBe(a.reputationAfter);
      expect(b.metrics.delivered).toBe(a.metrics.delivered);
      expect(inventoryValue(again.result!.lots)).toBe(inventoryValue(sim.result!.lots));
      expect(again.result!.lots).toEqual(sim.result!.lots);
    }
  });
});

describe('舊存檔換成台灣物價', () => {
  it('現金、拿鐵售價、庫存成本照比例換算一次；再讀不會重複換算', () => {
    const store = new MemoryStore();
    const s = newSession('old', store);
    s.confirmPlan(s.draft);
    playToday(s);
    const saved = readSave(store);
    if (!saved.ok) throw new Error('no save');
    // 做一份 0.5.0 以前的存檔：沒有 priceBasis、舊價格
    const old = structuredClone(saved.save);
    const toOld = (st: typeof old.state) => {
      delete st.priceBasis;
      st.cash = 1200;
      st.lattePrice = 95;
      st.lots = [makeLot('X', 'BEAN', 7, 9, 1, 30), makeLot('R', 'TAKEOUT_CUP', 2, 0, 1, null)];
    };
    toOld(old.state);
    toOld(old.lastPlayed!.prePlan);
    const { checksum: _sum, ...env } = old;
    writeSave(store, env);
    const first = GameSession.resume(content, store, 'x');
    expect(first.note).toContain('整天結算');
    expect(first.session.state.cash).toBe(32000);
    expect(first.session.state.lattePrice).toBe(115); // 95/65 × 80 = 116.9 → 5 元一階
    expect(first.session.state.lots.map((l) => l.unitCost)).toEqual([240, 0]);
    expect(first.session.lastPlayed!.prePlan.cash).toBe(32000);
    // 玩一天後存檔已是新版，再讀不換算
    first.session.confirmPlan(first.session.draft);
    playToday(first.session);
    const cash = first.session.state.cash;
    const again = GameSession.resume(content, store, 'x');
    expect(again.session.state.cash).toBe(cash);
    expect(again.note).toBeNull();
  });

  it('只算 30 分鐘的台灣物價存檔：現金乘 20、拿鐵售價不動', () => {
    const store = new MemoryStore();
    const s = newSession('half', store);
    s.confirmPlan(s.draft);
    playToday(s);
    const saved = readSave(store);
    if (!saved.ok) throw new Error('no save');
    const old = structuredClone(saved.save);
    old.state.priceBasis = 'TW-2026-12';
    old.state.cash = 1244;
    old.state.lattePrice = 95;
    old.state.lots = [makeLot('X', 'FRESH_MILK', 3, 18, 1, 5)];
    const { checksum: _sum, ...env } = old;
    writeSave(store, env);
    const { session, note } = GameSession.resume(content, store, 'x');
    expect(note).toContain('24,880');
    expect(session.state).toMatchObject({ cash: 24880, lattePrice: 95 });
    expect(session.state.lots[0]!.unitCost).toBe(360);
  });
});
