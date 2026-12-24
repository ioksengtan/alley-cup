import { describe, expect, it } from 'vitest';
import { DaySim } from '../../src/core/simulation';
import { makeBot } from '../../src/dev/bot';
import { DAY, cand, content, openingState, runUntil } from '../helpers/fixtures';

function scenario(cands: ReturnType<typeof cand>[], mutate?: Parameters<typeof openingState>[1]) {
  const { state, plan } = openingState('recipe', mutate);
  const sim = new DaySim(content, state, plan);
  sim.candidates = cands;
  return sim;
}

describe('P0-02 配方一致性', () => {
  it('美式扣豆 1、外帶杯 1；拿鐵扣豆 1 + 奶 1；零售付款只扣 1', () => {
    const sim = scenario([
      cand('A', { product: 'DR01' }),
      cand('B', { product: 'DR02', arriveTick: 400 }),
      cand('C', { segment: 'ELDER', product: 'RET01', arriveTick: 900 }),
    ]);
    const start = { bean: sim.stock('BEAN'), milk: sim.stock('FRESH_MILK'), cup: sim.stock('TAKEOUT_CUP'), bm: sim.stock('BOTTLED_MILK') };
    sim.runUntilDone(20000, makeBot());
    const r = sim.report!;
    expect(r.metrics.drinksSold).toEqual({ DR01: 1, DR02: 1 });
    expect(r.metrics.retailSold).toBe(1);
    expect(start.bean - sim.stock('BEAN')).toBe(2);
    expect(start.milk - sim.stock('FRESH_MILK')).toBe(1);
    expect(start.cup - sim.stock('TAKEOUT_CUP')).toBe(2);
    expect(start.bm - sim.stock('BOTTLED_MILK')).toBe(1);
    expect(r.itemRevenue).toBe((60 + 80 + 37) * DAY);
    // 成本：美式 12+5、拿鐵 12+18+5、瓶奶 28
    expect(r.cogs).toBe((17 + 35 + 28) * DAY);
  });

  it('內用用乾淨杯：交付後變髒杯，收去洗後回到杯架', () => {
    const sim = scenario([cand('S', { segment: 'STUDENT', product: 'DR01', dineInRoll: 0 })]);
    const cupsBefore = sim.stock('TAKEOUT_CUP');
    const bot = makeBot();
    runUntil(sim, (s) => s.metrics.delivered === 1, 4000, bot);
    expect(sim.cleanCups).toBe(content.economy.cleanCups - 1);
    expect(sim.stock('TAKEOUT_CUP')).toBe(cupsBefore);
    runUntil(sim, (s) => s.tableDirty.TABLE_1 || s.tableDirty.TABLE_2, 4000, bot);
    runUntil(sim, (s) => s.cleanCups === content.economy.cleanCups, 4000, bot);
    expect(sim.cleanCups).toBe(content.economy.cleanCups);
    expect(sim.tableDirty).toMatchObject({ TABLE_1: false, TABLE_2: false });
  });
});
