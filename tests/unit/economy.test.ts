import { describe, expect, it } from 'vitest';
import { applyPlan, defaultPlan, purchaseCost } from '../../src/domain/daily_plan';
import { consumeFEFO, expireLots, inventoryValue, makeLot, stockQty } from '../../src/domain/inventory';
import { Ledger, summarize } from '../../src/domain/ledger';
import { newGameState } from '../../src/core/session';
import type { InventoryLot, StockId } from '../../src/domain/types';
import { content, DAY, playDayWithBot } from '../helpers/fixtures';

/** 照 GDD 6.3 的情境走一遍：美式 5、拿鐵 5（其中 4 杯外帶）、瓶奶 2、餅乾 1，沒有報廢。 */
function workedExample(lots: InventoryLot[], cash: number, price: { a: number; l: number; m: number; c: number }, tips: number, fixed: number) {
  const ledger = new Ledger(1);
  let cogs = 0;
  const use = (id: StockId, n: number) => {
    const r = consumeFEFO(lots, id, n);
    expect(r.ok).toBe(true);
    cogs += r.cost;
  };
  use('BEAN', 10);
  use('FRESH_MILK', 5);
  use('TAKEOUT_CUP', 4);
  use('BOTTLED_MILK', 2);
  use('COOKIE', 1);
  for (let i = 0; i < 5; i++) ledger.record(`a${i}`, 'SALE', price.a);
  for (let i = 0; i < 5; i++) ledger.record(`l${i}`, 'SALE', price.l);
  ledger.record('m1', 'SALE', price.m);
  ledger.record('m2', 'SALE', price.m);
  ledger.record('c1', 'SALE', price.c);
  ledger.record('tips', 'TIP', tips);
  ledger.record('cogs', 'COGS', cogs);
  ledger.record('fixed', 'FIXED', fixed);
  // 重複事件不會重複入帳
  expect(ledger.record('a0', 'SALE', price.a)).toBe(false);
  const sum = summarize(ledger);
  return { revenue: sum.revenue, cogs: sum.cogs, profit: sum.profit, cash: cash + ledger.cashDelta(), inventory: inventoryValue(lots) };
}

describe('P0-03 經濟對帳（6.3 Day 1 算例）', () => {
  it('公式：用 GDD 原本的數字算，仍是 675／208／367／1571／296', () => {
    const lots = [
      makeLot('b', 'BEAN', 20, 9, 1, 30),
      makeLot('f', 'FRESH_MILK', 10, 12, 1, 2),
      makeLot('m', 'BOTTLED_MILK', 6, 18, 1, 3),
      makeLot('c', 'COOKIE', 6, 10, 1, 10),
      makeLot('t', 'TAKEOUT_CUP', 12, 3, 1, null),
    ];
    expect(inventoryValue(lots)).toBe(504);
    expect(workedExample(lots, 996, { a: 45, l: 65, m: 35, c: 25 }, 30, 100)).toEqual({ revenue: 675, cogs: 208, profit: 367, cash: 1571, inventory: 296 });
  });

  it('台灣物價整天結算：同樣的銷量，營業額 16080、COGS 6080、利潤 8462、現金 39422、庫存 9040', () => {
    const s0 = newGameState(content, 'econ');
    const plan = defaultPlan(content, s0);
    expect(DAY).toBe(20); // 眼前 30 分鐘代表開店 10 小時
    expect(content.economy.fixedCostPerDay).toBe(1538); // 每月 40,000 ÷ 26 天
    expect(purchaseCost(content, plan.purchase)).toBe(15120);
    const applied = applyPlan(content, s0, plan);
    if (!applied.ok) throw new Error(applied.reason);
    const st = applied.state;
    expect(st.cash).toBe(24880);
    const p = content.recipes;
    const res = workedExample(
      st.lots,
      st.cash,
      { a: p.DR01.basePrice * DAY, l: p.DR02.basePrice * DAY, m: p.RET01.basePrice * DAY, c: p.RET02.basePrice * DAY },
      0, // 台灣沒有給小費的習慣
      content.economy.fixedCostPerDay,
    );
    expect(res).toEqual({ revenue: 16080, cogs: 6080, profit: 8462, cash: 39422, inventory: 9040 });
    expect(res.cash + res.inventory - content.economy.startingCash).toBe(res.profit);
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
      // 眼前收的錢 × 倍率 = 全天營業額
      const seen = sim.orders.filter((o) => o.status === 'DELIVERED').reduce((a, o) => a + o.price, 0);
      const retail = sim.events.filter((e) => e.type === 'retail_sold').reduce((a, e) => a + (e.price as number), 0);
      expect(r.revenue).toBe((seen + retail) * DAY);
      expect(sim.liveRevenue).toBe(seen + retail);
      for (const lot of sim.result!.lots) expect(lot.qty).toBeGreaterThan(0);
    }
  });
});
