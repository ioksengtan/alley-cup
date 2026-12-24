import { describe, expect, it } from 'vitest';
import { makeBot } from '../../src/dev/bot';
import { applyRestockChoice, checkPlan, fixedCostDue, RESTOCK_IDS, STOCK_IDS, suggestPurchase } from '../../src/domain/daily_plan';
import { content, newSession } from '../helpers/fixtures';

describe('防破產：保底營業（GDD 6.5）', () => {
  it('現金低於保底固定費也能保底開店，收店後現金不會變負的', () => {
    for (const cash of [0, 240, 499, 500, 1537]) {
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

  it('固定費：一般營業全額；保底營業最多 500，收店時現金不夠就只收到 0', () => {
    expect(fixedCostDue(content, false, 10)).toBe(1538);
    expect(fixedCostDue(content, true, 9000)).toBe(500);
    expect(fixedCostDue(content, true, 240)).toBe(240);
    expect(fixedCostDue(content, true, 0)).toBe(0);
  });

  it('現金付得出固定費時不能選保底；保底開店買不起選的貨會被擋下', () => {
    const s = newSession('rescue-check');
    s.state.day = 2;
    const plan = structuredClone(s.draft);
    plan.rescue = true;
    expect(checkPlan(content, s.state, plan).ok).toBe(false);
    s.state.cash = 600;
    for (const id of STOCK_IDS) plan.purchase[id] = 0;
    plan.purchase.BEAN = 3; // 全天 60 份，720 元
    const r = checkPlan(content, s.state, plan);
    expect(r.ok).toBe(false);
    plan.purchase.BEAN = 2; // 全天 40 份，480 元
    expect(checkPlan(content, s.state, plan).ok).toBe(true);
  });
});
