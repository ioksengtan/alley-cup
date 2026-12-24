import { describe, expect, it } from 'vitest';
import { secToTicks } from '../../src/core/game_clock';
import { DaySim } from '../../src/core/simulation';
import type { StationId } from '../../src/domain/types';
import { DAY, cand, content, openingState, runUntil } from '../helpers/fixtures';

function sim1(cands = [] as ReturnType<typeof cand>[]) {
  const { state, plan } = openingState('hold');
  const sim = new DaySim(content, state, plan);
  sim.candidates = cands;
  return sim;
}
const idle = (s: DaySim) => s.player.tasks.length === 0 && !s.player.action;
function go(sim: DaySim, ...targets: (StationId | [StationId, number])[]) {
  for (const t of targets) {
    const [target, slot] = Array.isArray(t) ? t : [t, undefined];
    sim.enqueue({ type: 'INTERACT', target, ...(slot === undefined ? {} : { slot }) });
    runUntil(sim, idle, 800);
  }
}
const makeShot = (sim: DaySim) => go(sim, 'GRINDER', 'GRINDER', 'ESPRESSO', 'ESPRESSO');
const makeMilk = (sim: DaySim) => go(sim, 'MILK', 'MILK');

describe('置物檯', () => {
  it('沒有單也能先做：濃縮放上去，客人點了再拿去出餐', () => {
    const sim = sim1([cand('A', { arriveTick: 700 })]);
    makeShot(sim);
    go(sim, 'HOLD');
    expect(sim.held).toBeNull();
    expect(sim.holdItem(0)?.kind).toBe('ESPRESSO');
    expect(sim.stock('BEAN')).toBe(19);
    runUntil(sim, (s) => s.cashierState() === 'ok', 2000);
    go(sim, 'CASHIER', 'HOLD', 'SERVE');
    runUntil(sim, (s) => s.deliverableSlot() !== null, 600);
    go(sim, 'SERVE');
    expect(sim.metrics.delivered).toBe(1);
    expect(sim.stock('BEAN')).toBe(19); // 沒有多扣一份豆
    sim.runUntilDone();
    // 帳平：期初庫存 − 已售成本 − 浪費 = 期末庫存
    expect(sim.report!.cogs).toBe((12 + 5) * DAY);
    expect(sim.report!.waste).toBe(0);
  });

  it('奶泡點濃縮那格會合成拿鐵；一杯拿鐵單直接出餐，成本不遺失', () => {
    const sim = sim1([cand('L', { product: 'DR02', arriveTick: 760 })]);
    makeShot(sim);
    go(sim, 'HOLD');
    makeMilk(sim);
    go(sim, ['HOLD', 0]);
    expect(sim.holdItem(0)?.kind).toBe('LATTE');
    expect(sim.holdItem(0)?.cost).toBe((12 + 18) * DAY);
    runUntil(sim, (s) => s.cashierState() === 'ok', 2000);
    go(sim, 'CASHIER', 'HOLD', 'SERVE');
    runUntil(sim, (s) => s.deliverableSlot() !== null, 600);
    go(sim, 'SERVE');
    sim.runUntilDone();
    expect(sim.report!.metrics.drinksSold).toEqual({ DR01: 0, DR02: 1 });
    expect(sim.report!.cogs).toBe((12 + 18 + 5) * DAY);
  });

  it('只點置物檯、不指定格子：奶泡放在空格，不會自己跟濃縮合成', () => {
    const sim = sim1();
    makeShot(sim);
    go(sim, 'HOLD');
    makeMilk(sim);
    go(sim, 'HOLD');
    expect(sim.hold.map((_, i) => sim.holdItem(i)?.kind ?? null)).toEqual(['ESPRESSO', 'MILK', null]);
  });

  it('保鮮時間：濃縮 20 秒後 −15，拿起來再放回去接著算，45 秒報廢並記浪費', () => {
    const sim = sim1();
    while (sim.phase !== 'SERVICE') sim.step();
    makeShot(sim);
    go(sim, 'HOLD');
    const it0 = sim.holdItem(0)!;
    const base = it0.penalty;
    while ((it0.heldTicks ?? 0) < secToTicks(19)) sim.step();
    expect(it0.penalty).toBe(base);
    go(sim, 'HOLD'); // 拿起來
    expect(sim.held?.id).toBe(it0.id);
    go(sim, 'HOLD'); // 放回去
    while ((it0.heldTicks ?? 0) <= secToTicks(20)) sim.step();
    expect(it0.penalty).toBe(base + 15);
    runUntil(sim, (s) => s.hold[0] === null, 1000);
    expect(it0.heldTicks).toBe(secToTicks(45));
    expect(sim.ledger.sum('WASTE')).toBe(12 * DAY);
    expect(sim.metrics.holdWasted).toBe(1);
  });

  it('滿了會拒絕、髒杯和貨品不能放，手上的東西不會消失', () => {
    const sim = sim1();
    for (let i = 0; i < 3; i++) go(sim, 'GRINDER', 'GRINDER', 'HOLD');
    expect(sim.hold.every(Boolean)).toBe(true);
    go(sim, 'GRINDER', 'GRINDER', 'HOLD');
    expect(sim.held?.kind).toBe('GROUNDS');
    expect(sim.events.some((e) => e.reason === 'hold_full')).toBe(true);
    const sim2 = sim1();
    sim2.tableDirty.TABLE_1 = true;
    go(sim2, 'TABLE_1', 'HOLD');
    expect(sim2.held?.kind).toBe('DIRTY_CUP');
    go(sim2, 'WASH', 'HOLD');
    expect(sim2.events.some((e) => e.reason === 'hold_empty')).toBe(true);
  });

  it('打烊時沒用完的算浪費，庫存與現金仍對得起來', () => {
    const sim = sim1();
    const before = sim.game.lots.reduce((a, l) => a + l.qty * l.unitCost, 0);
    while (sim.secondsLeft > 12 || sim.phase !== 'SERVICE') sim.step();
    go(sim, 'GRINDER', 'GRINDER', 'HOLD');
    sim.runUntilDone();
    const r = sim.report!;
    expect(r.waste).toBe(12 * DAY);
    expect(before - r.cogs - r.waste).toBe(r.inventoryValue);
    expect(r.cashEnd).toBe(r.cashStart + r.revenue - r.fixed);
  });
});
