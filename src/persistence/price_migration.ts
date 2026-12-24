import type { Content } from '../domain/content';
import { clampPrice } from '../domain/daily_plan';
import type { DayPlan, GameState } from '../domain/types';
import type { SaveEnvelope } from './game_save';

/** 以前的物價：換算存檔用。沒寫 priceBasis 的是 GDD 6.1 原金額；TW-2026-12 是只算 30 分鐘的台灣物價。 */
const GDD = { startingCash: 1500, lattePrice: 65 };
const HALF_HOUR = { basis: 'TW-2026-12', startingCash: 2000, lattePrice: 80 };

/**
 * 0.5.1 把金額改成台灣行情，0.6.0 改成整天結算。舊存檔照起始現金的比例換算一次：
 * 現金依起始現金的比例、拿鐵售價依基準價的比例、庫存改用新的進價（免費救濟品仍是 0）。
 * 已經結算的日報是歷史紀錄，不改。
 */
export function migratePrices(content: Content, save: SaveEnvelope): { save: SaveEnvelope; changed: boolean } {
  const basis = content.economy.priceBasis;
  if (save.state.priceBasis === basis) return { save, changed: false };
  const OLD = save.state.priceBasis === HALF_HOUR.basis ? HALF_HOUR : GDD;
  const base = content.recipes.DR02.basePrice;
  const price = (p: number) => clampPrice(content, base, (p / OLD.lattePrice) * base);
  const plan = (p: DayPlan): DayPlan => ({ ...p, lattePrice: price(p.lattePrice) });
  const state = (s: GameState): GameState => ({
    ...s,
    priceBasis: basis,
    cash: Math.round((s.cash / OLD.startingCash) * content.economy.startingCash),
    lattePrice: price(s.lattePrice),
    lots: s.lots.map((l) => ({ ...l, unitCost: l.unitCost === 0 ? 0 : content.stock[l.stockId].unitCost })),
    lastPlan: s.lastPlan ? plan(s.lastPlan) : null,
  });
  return {
    changed: true,
    save: {
      ...save,
      state: state(save.state),
      plan: save.plan ? plan(save.plan) : null,
      lastPlayed: save.lastPlayed
        ? { day: save.lastPlayed.day, prePlan: state(save.lastPlayed.prePlan), plan: plan(save.lastPlayed.plan) }
        : null,
    },
  };
}
