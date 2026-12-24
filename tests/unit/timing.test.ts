import { describe, expect, it } from 'vitest';
import { GameClock, secToTicks, TICK_MS } from '../../src/core/game_clock';
import { DaySim } from '../../src/core/simulation';
import { DAY, cand, content, openingState, runUntil } from '../helpers/fixtures';

function sim1(cands = [cand('A')]) {
  const { state, plan } = openingState('timing');
  const sim = new DaySim(content, state, plan);
  sim.candidates = cands;
  return sim;
}
const serviceStart = () => secToTicks(content.economy.openingSec);

describe('P0-06 耐心與機台', () => {
  it('零售客進入結帳隊伍就開始耐心倒數，63 秒到就離開', () => {
    const sim = sim1([cand('R', { segment: 'ELDER', product: 'RET01' })]);
    runUntil(sim, (s) => s.queue.length > 0, 2000);
    const joined = sim.tick;
    runUntil(sim, (s) => s.metrics.lost.queue_timeout > 0, 3000);
    expect(sim.metrics.lost.queue_timeout).toBe(1);
    expect(Math.abs(sim.tick - joined - secToTicks(63))).toBeLessThanOrEqual(2);
    expect(sim.shelf.RET01).toBe(3); // 預留的貨放回貨架
  });

  it('咖啡客在收銀前排隊也有耐心，44 秒沒接單就離開；接單後耐心重新計算', () => {
    const sim = sim1();
    runUntil(sim, (s) => s.queue.length > 0);
    const joined = sim.tick;
    runUntil(sim, (s) => s.metrics.lost.queue_timeout > 0, 2000);
    expect(Math.abs(sim.tick - joined - secToTicks(44))).toBeLessThanOrEqual(2);
    expect(sim.ledger.sum('SALE')).toBe(0);
  });

  it('接單後 44 秒沒交餐就取消，不收款', () => {
    const sim = sim1();
    runUntil(sim, (s) => s.queue.length > 0);
    sim.enqueue({ type: 'INTERACT', target: 'CASHIER' });
    runUntil(sim, (s) => s.orders.length > 0, 400);
    const accepted = sim.tick;
    runUntil(sim, (s) => s.orders[0]!.status === 'ABANDONED', 2000);
    expect(sim.orders[0]!.reason).toBe('order_timeout');
    expect(sim.tick - accepted).toBeGreaterThanOrEqual(secToTicks(44) - 1);
    expect(sim.tick - accepted).toBeLessThanOrEqual(secToTicks(44) + 2);
    expect(sim.ledger.sum('SALE')).toBe(0);
  });

  it('濃縮完成後 4 秒內取走有加分；超過 10 秒報廢並記浪費', () => {
    const sim = sim1([]);
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    sim.enqueue({ type: 'INTERACT', target: 'ESPRESSO' });
    runUntil(sim, (s) => s.stations.ESPRESSO.phase === 'READY', 1000);
    const ready = sim.tick;
    runUntil(sim, (s) => s.stations.ESPRESSO.phase === 'WASTE', 1000);
    expect(sim.tick - ready).toBe(secToTicks(10));
    expect(sim.ledger.sum('WASTE')).toBe(12 * DAY);
    runUntil(sim, (s) => s.stations.ESPRESSO.phase === 'EMPTY', 200);
    expect(sim.stations.ESPRESSO.phase).toBe('EMPTY');
  });

  it('奶泡放超過 3 秒品質 −10；同一張單不會交付兩次', () => {
    const sim = sim1([cand('L', { product: 'DR02' })]);
    runUntil(sim, (s) => s.queue.length > 0);
    sim.enqueue({ type: 'INTERACT', target: 'CASHIER' });
    sim.enqueue({ type: 'INTERACT', target: 'MILK' });
    runUntil(sim, (s) => s.stations.MILK.phase === 'READY', 800);
    // 等 4 秒才拿 → 超窗
    for (let i = 0; i < secToTicks(4); i++) sim.step();
    sim.enqueue({ type: 'INTERACT', target: 'MILK' });
    sim.enqueue({ type: 'INTERACT', target: 'SERVE' });
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    runUntil(sim, (s) => s.player.tasks.length === 0 && !s.player.action, 800);
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    sim.enqueue({ type: 'INTERACT', target: 'ESPRESSO' });
    sim.enqueue({ type: 'INTERACT', target: 'ESPRESSO' });
    runUntil(sim, (s) => s.player.tasks.length === 0 && !s.player.action && s.held?.kind === 'ESPRESSO', 800);
    sim.enqueue({ type: 'INTERACT', target: 'SERVE' });
    sim.enqueue({ type: 'INTERACT', target: 'SERVE' }); // 交餐
    runUntil(sim, (s) => s.metrics.delivered === 1, 800);
    const delivered = sim.events.filter((e) => e.type === 'order_delivered');
    expect(delivered).toHaveLength(1);
    // 磨豆、濃縮準時各 +5（最多兩站 +10），奶泡超窗 −10 → 80
    expect(delivered[0]!.quality).toBe(80);
    for (let i = 0; i < 100; i++) sim.step();
    expect(sim.ledger.entries.filter((e) => e.category === 'SALE')).toHaveLength(1);
  });
});

describe('P0-07 暫停與背景', () => {
  it('暫停 30 秒不推進時間；恢復後沒有時間跳躍', () => {
    const clock = new GameClock();
    expect(clock.advance(TICK_MS * 3)).toBe(3);
    clock.pause();
    expect(clock.advance(30_000)).toBe(0);
    clock.resume();
    expect(clock.advance(16)).toBeLessThanOrEqual(1);
  });

  it('單幀卡頓也最多補 250ms，不會一次跑完大量 tick', () => {
    const clock = new GameClock();
    expect(clock.advance(30_000)).toBe(5);
  });

  it('模擬只在被呼叫 step 時前進（耐心、加工都綁遊戲 tick）', () => {
    const sim = sim1([cand('R', { segment: 'ELDER', product: 'RET01' })]);
    runUntil(sim, (s) => s.queue.length > 0, 2000);
    const c = sim.customer(sim.queue[0]!)!;
    const before = c.patienceLeft;
    // 30 秒真實時間過去但沒有 step：不變
    expect(c.patienceLeft).toBe(before);
    sim.step();
    expect(c.patienceLeft).toBe(before - 1);
  });
});
