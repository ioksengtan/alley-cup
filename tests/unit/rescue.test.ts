import { describe, expect, it } from 'vitest';
import { makeBot } from '../../src/dev/bot';
import { makeLot } from '../../src/domain/inventory';
import { applyRestockChoice, checkPlan, fixedCostDue, minStockCost, RESTOCK_IDS, STOCK_IDS, suggestPurchase } from '../../src/domain/daily_plan';
import { content, newSession } from '../helpers/fixtures';

describe('防破產：保底營業（GDD 6.5）', () => {
  it('現金低於 30 元也能保底開店，收店後現金不會變負的', () => {
    for (const cash of [0, 12, 29, 30, 99]) {
      const s = newSession('rescue-' + cash);
      s.state.cash = cash;
      s.state.day = 2;
      s.state.tutorialDone = true;
      expect(s.canRescue).toBe(true);
      const plan = structuredClone(s.draft);
      plan.rescue = true;
      for (const id of STOCK_IDS) plan.purchase[id] = 0;
      const res = s.confirmPlan(plan);
      expect(res, `cash ${cash}`).toEqual({ ok: true });
      s.sim!.runUntilDone(20000, makeBot());
      const rep = s.commitDay();
      expect(s.state.cash).toBeGreaterThanOrEqual(0);
      expect(rep.cashEnd).toBe(s.state.cash);
    }
  });
});

describe('保底開店的計畫與固定費', () => {
  it('勾保底後，照建議補貨不會把清掉的採購量加回去', () => {
    const s = newSession('rescue-ui');
    s.state.cash = 20;
    s.state.day = 2;
    const plan = structuredClone(s.draft);
    const sug = suggestPurchase(content, s.state, plan.lattePrice);
    plan.rescue = true;
    for (const id of STOCK_IDS) plan.purchase[id] = 0;
    // 計畫頁每次重畫都會跑這一步；「照建議補貨」預設是開的
    applyRestockChoice(plan, sug, true, false);
    applyRestockChoice(plan, sug, true, false);
    for (const id of RESTOCK_IDS) expect(plan.purchase[id]).toBe(0);
    expect(checkPlan(content, s.state, plan).ok).toBe(true);
    // 取消保底後恢復照建議補貨
    plan.rescue = false;
    applyRestockChoice(plan, sug, true, false);
    for (const id of RESTOCK_IDS) expect(plan.purchase[id]).toBe(sug[id]);
  });

  it('固定費：一般營業全額；保底營業最多 30，收店時現金不夠就只收到 0', () => {
    expect(fixedCostDue(content, false, 10)).toBe(100);
    expect(fixedCostDue(content, true, 500)).toBe(30);
    expect(fixedCostDue(content, true, 12)).toBe(12);
    expect(fixedCostDue(content, true, 0)).toBe(0);
  });

  it('現金付得出固定費時不能選保底；保底開店買不起選的貨會被擋下', () => {
    const s = newSession('rescue-check');
    s.state.day = 2;
    const plan = structuredClone(s.draft);
    plan.rescue = true;
    expect(checkPlan(content, s.state, plan).ok).toBe(false);
    s.state.cash = 20;
    for (const id of STOCK_IDS) plan.purchase[id] = 0;
    plan.purchase.BEAN = 3; // 27 元
    const r = checkPlan(content, s.state, plan);
    expect(r.ok).toBe(false);
    plan.purchase.BEAN = 2; // 18 元
    expect(checkPlan(content, s.state, plan).ok).toBe(true);
  });
});

function rescueSession(seed: string, cash = 20) {
  const s = newSession(seed);
  s.state.cash = cash;
  s.state.day = 2;
  s.state.tutorialDone = true;
  s.state.lots = [];
  const plan = structuredClone(s.draft);
  plan.rescue = true;
  for (const id of STOCK_IDS) plan.purchase[id] = 0;
  return { s, plan };
}

describe('保底營業的需求（第二輪審查 P1）', () => {
  it('保底日是 4 筆固定的外帶美式，用送的 4 份豆和 4 個杯子就能全部做完', () => {
    for (let i = 0; i < 10; i++) {
      const { s, plan } = rescueSession('rescue-demand-' + i);
      expect(s.confirmPlan(plan)).toEqual({ ok: true });
      const sim = s.sim!;
      expect(sim.candidates).toHaveLength(content.economy.rescue.customers);
      expect(sim.candidates.every((c) => c.product === 'DR01')).toBe(true);
      sim.runUntilDone(20000, makeBot());
      expect(sim.completedCount, `seed ${i}`).toBe(4);
      expect(sim.events.some((e) => e.type === 'out_of_stock' || e.type === 'price_rejected' || e.type === 'customer_lost')).toBe(false);
    }
  });
});

describe('最低備貨判斷（第二輪審查 P2）', () => {
  it('付得起固定費但買不起 4 份豆和 4 個杯子時，可以選保底', () => {
    const { s } = rescueSession('min-stock', 130); // 130 − 100 = 30 < 4×9 + 4×3 = 48
    expect(minStockCost(content, s.state)).toBe(48);
    expect(s.canRescue).toBe(true);
    s.state.cash = 148;
    expect(s.canRescue).toBe(false);
    // 倉庫已有的貨會扣掉
    s.state.cash = 130;
    s.state.lots = [makeLot('L1', 'BEAN', 4, 9, 2, 30)];
    expect(minStockCost(content, s.state)).toBe(12);
    expect(s.canRescue).toBe(false);
  });
});
