import { describe, expect, it } from 'vitest';
import { DaySim } from '../../src/core/simulation';
import { makeBot } from '../../src/dev/bot';
import { cand, content, openingState, playDayWithBot } from '../helpers/fixtures';

describe('P0-04 缺貨因果', () => {
  const latteFan = () => [cand('L', { product: 'DR02', substituteRoll: 1 })];

  it('鮮奶 = 0 時出現缺貨原因，不能憑空做出拿鐵', () => {
    const { state, plan } = openingState('stock', (p) => (p.purchase.FRESH_MILK = 0));
    const sim = new DaySim(content, state, plan);
    sim.candidates = latteFan();
    sim.runUntilDone(20000, makeBot());
    const r = sim.report!;
    expect(r.metrics.drinksSold.DR02).toBe(0);
    expect(r.metrics.lost.out_of_stock).toBe(1);
    expect(r.metrics.stockoutByProduct.DR02).toBe(1);
    expect(sim.events.some((e) => e.type === 'out_of_stock' && e.product === 'DR02')).toBe(true);
    expect(r.diagnosis[0]!.title).toContain('拿鐵缺料');
  });

  it('同 seed、同操作，備足鮮奶就能完成這張拿鐵', () => {
    const { state, plan } = openingState('stock');
    const sim = new DaySim(content, state, plan);
    sim.candidates = latteFan();
    sim.runUntilDone(20000, makeBot());
    expect(sim.report!.metrics.drinksSold.DR02).toBe(1);
    expect(sim.report!.metrics.lost.out_of_stock).toBe(0);
  });

  it('整天：鮮奶 0 的缺貨次數 > 備足鮮奶', () => {
    let none = 0;
    let full = 0;
    for (let i = 0; i < 10; i++) {
      none += playDayWithBot(`s${i}`, (p) => (p.purchase.FRESH_MILK = 0)).report!.metrics.stockoutByProduct.DR02 ?? 0;
      full += playDayWithBot(`s${i}`).report!.metrics.stockoutByProduct.DR02 ?? 0;
    }
    expect(none).toBeGreaterThan(full);
  });
});

describe('P0-05 定價因果', () => {
  it('20 個 seed：拿鐵 120 元的接受人數平均比 80 元至少低 20%；價拒與缺貨分開記', () => {
    let acceptLow = 0;
    let acceptHigh = 0;
    for (let i = 0; i < 20; i++) {
      const seed = `price-${i}`;
      const low = playDayWithBot(seed, (p) => (p.lattePrice = 80));
      const high = playDayWithBot(seed, (p) => (p.lattePrice = 120));
      // 同一串候選客
      expect(high.candidates.map((c) => [c.id, c.arriveTick, c.product])).toEqual(
        low.candidates.map((c) => [c.id, c.arriveTick, c.product]),
      );
      const latteCands = low.candidates.filter((c) => c.product === 'DR02').length;
      acceptLow += latteCands - (low.report!.metrics.priceRejectByProduct.DR02 ?? 0);
      acceptHigh += latteCands - (high.report!.metrics.priceRejectByProduct.DR02 ?? 0);
      const rejectEvents = high.events.filter((e) => e.type === 'price_rejected').length;
      expect(rejectEvents).toBe(high.report!.metrics.lost.price_rejected);
    }
    expect(acceptHigh).toBeLessThanOrEqual(acceptLow * 0.8);
  });
});
