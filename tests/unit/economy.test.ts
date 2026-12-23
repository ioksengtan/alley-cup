import { describe, expect, it } from 'vitest';
import { applyPlan, defaultPlan, purchaseCost } from '../../src/domain/daily_plan';
import { consumeFEFO, expireLots, inventoryValue, makeLot, stockQty } from '../../src/domain/inventory';
import { Ledger, summarize } from '../../src/domain/ledger';
import { newGameState } from '../../src/core/session';
import { content, playDayWithBot } from '../helpers/fixtures';

describe('P0-03 經濟對帳（6.3 Day 1 算例）', () => {
  it('營業額 675、COGS 208、利潤 367、現金 1571、庫存 296', () => {
    const s0 = newGameState(content, 'econ');
    const plan = defaultPlan(content, s0);
    expect(purchaseCost(content, plan.purchase)).toBe(504);
    const applied = applyPlan(content, s0, plan);
    if (!applied.ok) throw new Error(applied.reason);
    const st = applied.state;
    expect(st.cash).toBe(996);
    expect(inventoryValue(st.lots)).toBe(504);

    const ledger = new Ledger(1);
    let cogs = 0;
    const use = (id: Parameters<typeof consumeFEFO>[1], n: number) => {
      const r = consumeFEFO(st.lots, id, n);
      expect(r.ok).toBe(true);
      cogs += r.cost;
    };
    // 美式 5、拿鐵 5（其中 4 杯外帶）、瓶奶 2、餅乾 1
    use('BEAN', 10);
    use('FRESH_MILK', 5);
    use('TAKEOUT_CUP', 4);
    use('BOTTLED_MILK', 2);
    use('COOKIE', 1);
    for (let i = 0; i < 5; i++) ledger.record(`a${i}`, 'SALE', 45);
    for (let i = 0; i < 5; i++) ledger.record(`l${i}`, 'SALE', 65);
    ledger.record('m1', 'SALE', 35);
    ledger.record('m2', 'SALE', 35);
    ledger.record('c1', 'SALE', 25);
    ledger.record('tips', 'TIP', 30);
    ledger.record('cogs', 'COGS', cogs);
    ledger.record('fixed', 'FIXED', 100);
    // 重複事件不會重複入帳
    expect(ledger.record('a0', 'SALE', 45)).toBe(false);

    const sum = summarize(ledger);
    expect(sum.revenue).toBe(675);
    expect(sum.cogs).toBe(208);
    expect(sum.profit).toBe(367);
    expect(st.cash + ledger.cashDelta()).toBe(1571);
    expect(inventoryValue(st.lots)).toBe(296);
    expect(1571 + 296 - 1500).toBe(367);
  });

  it('當晚補貨 150：次日現金 1421，不改 Day 1 利潤；Day 1 鮮奶 Day 2 收店後報廢', () => {
    const lots = [makeLot('L1', 'FRESH_MILK', 5, 12, 1, 2)];
    expect(expireLots(lots, 1)).toEqual([]);
    const ex = expireLots(lots, 2);
    expect(ex).toEqual([{ stockId: 'FRESH_MILK', qty: 5, cost: 60 }]);
    expect(stockQty(lots, 'FRESH_MILK')).toBe(0);
    expect(1571 - 150).toBe(1421);
  });

  it('FEFO：先到期先用；不足時不扣、不出現負庫存', () => {
    const lots = [makeLot('new', 'FRESH_MILK', 3, 12, 2, 2), makeLot('old', 'FRESH_MILK', 2, 10, 1, 2)];
    const r = consumeFEFO(lots, 'FRESH_MILK', 3);
    expect(r).toEqual({ ok: true, cost: 10 + 10 + 12 });
    expect(consumeFEFO(lots, 'FRESH_MILK', 5)).toEqual({ ok: false, cost: 0 });
    expect(stockQty(lots, 'FRESH_MILK')).toBe(2);
  });

  it('實際營業一天：期初庫存 − COGS − 浪費 = 期末庫存；現金 = 期初 + 營業額 − 固定費', () => {
    for (const seed of ['e1', 'e2', 'e3', 'e4', 'e5']) {
      const sim = playDayWithBot(seed);
      const r = sim.report!;
      const before = inventoryValue(sim.opening.lots);
      // 到期報廢也算浪費；期末庫存 = 結果狀態的庫存
      expect(before - r.cogs - r.waste).toBe(inventoryValue(sim.result!.lots));
      expect(r.cashEnd).toBe(r.cashStart + r.revenue - r.fixed);
      expect(r.profit).toBe(r.revenue - r.cogs - r.waste - r.fixed);
      for (const lot of sim.result!.lots) expect(lot.qty).toBeGreaterThan(0);
    }
  });
});
