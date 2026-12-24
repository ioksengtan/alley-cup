import { describe, expect, it } from 'vitest';
import { GameSession } from '../../src/core/session';
import { DaySim } from '../../src/core/simulation';
import { makeBot } from '../../src/dev/bot';
import { checkPlan, defaultPlan } from '../../src/domain/daily_plan';
import { setClerks } from '../../src/domain/shop';
import type { ClerkJob } from '../../src/domain/types';
import { MemoryStore } from '../../src/persistence/save_store';
import { DAY, cand, content, newSession, openingState, runUntil } from '../helpers/fixtures';

function withClerk(job: ClerkJob, cands: ReturnType<typeof cand>[] = []) {
  const { state, plan } = openingState('clerk', (p) => setClerks(p, [job]));
  const sim = new DaySim(content, state, plan);
  sim.candidates = cands;
  return sim;
}

describe('店員一天只做一種工作（GDD 9.2）', () => {
  it('收銀：店長不動，店員自己接單和結帳', () => {
    const sim = withClerk('CASHIER', [cand('A'), cand('R', { segment: 'ELDER', product: 'RET02', arriveTick: 60 })]);
    runUntil(sim, (s) => s.metrics.retailSold === 1 && s.orders.length === 1, 3000);
    expect(sim.player.cell).toEqual(content.map.spawn);
    expect(sim.clerk!.tasksDone).toBe(2);
  });

  it('外場：收髒杯、走出入口回內場、放進洗杯台', () => {
    const sim = withClerk('FLOOR');
    while (sim.phase !== 'SERVICE') sim.step();
    sim.cleanCups = 5;
    sim.tableDirty.TABLE_2 = true;
    let usedGate = false;
    runUntil(sim, (s) => s.cleanCups === 6, 2000, (s) => {
      if (content.map.zones[s.clerk!.cell.y]![s.clerk!.cell.x] === 'GATE') usedGate = true;
    });
    expect(sim.cleanCups).toBe(6);
    expect(usedGate).toBe(true);
  });

  it('外場：沒有髒杯時補貨，架上剩 1 件才補，剩 2 件不動', () => {
    const sim = withClerk('FLOOR');
    while (sim.phase !== 'SERVICE') sim.step();
    sim.shelf.RET01 = 2;
    for (let i = 0; i < 200; i++) sim.step();
    expect(sim.shelf.RET01).toBe(2);
    sim.shelf.RET01 = 1;
    runUntil(sim, (s) => s.shelf.RET01 === 3, 2000);
    expect(sim.shelf.RET01).toBe(3);
  });

  it('磨豆、打奶泡：有人要喝才做，放到置物檯；沒單不浪費原料', () => {
    for (const [job, kind, stockId] of [['GRIND', 'GROUNDS', 'BEAN'], ['STEAM', 'MILK', 'FRESH_MILK']] as const) {
      const none = withClerk(job);
      const before = none.stock(stockId);
      none.runUntilDone();
      expect(none.stock(stockId)).toBe(before);
      const sim = withClerk(job, [cand('L', { product: 'DR02' })]);
      runUntil(sim, (s) => s.holdItem(0) !== null, 2000);
      expect(sim.holdItem(0)?.kind).toBe(kind);
      for (let i = 0; i < 100; i++) sim.step();
      expect(before - sim.stock(stockId)).toBe(1);
    }
  });

  it('磨豆：義式機空著就直接放粉；打奶泡：有拿鐵單就直接送到出餐台。店長只要拿濃縮', () => {
    const grind = withClerk('GRIND', [cand('A')]);
    runUntil(grind, (s) => s.queue.length > 0, 2000);
    grind.enqueue({ type: 'INTERACT', target: 'CASHIER' });
    runUntil(grind, (s) => s.stations.ESPRESSO.phase === 'READY', 2000);
    expect(grind.stations.ESPRESSO.phase).toBe('READY');
    expect(grind.hold.every((h) => h === null)).toBe(true);

    const steam = withClerk('STEAM', [cand('L', { product: 'DR02' })]);
    runUntil(steam, (s) => s.queue.length > 0, 2000);
    steam.enqueue({ type: 'INTERACT', target: 'CASHIER' });
    runUntil(steam, (s) => s.cups.some((c) => c?.hasMilk), 2000);
    expect(steam.cups.filter((c) => c?.hasMilk)).toHaveLength(1);
  });

  it('「讓我接手」：店員停手去旁邊，店長可以自己收銀；日薪照付', () => {
    const sim = withClerk('CASHIER', [cand('A')]);
    sim.enqueue({ type: 'CLERK_PAUSE', paused: true });
    runUntil(sim, (s) => s.cashierState() === 'ok', 2000);
    for (let i = 0; i < 100; i++) sim.step();
    expect(sim.orders).toHaveLength(0);
    sim.enqueue({ type: 'INTERACT', target: 'CASHIER' });
    runUntil(sim, (s) => s.orders.length === 1, 600);
    expect(sim.orders).toHaveLength(1);
    sim.runUntilDone();
    expect(sim.report!.wage).toBe(2050);
  });

  it('教學期間店員先不動手', () => {
    const { state, plan } = openingState('tut', (p) => setClerks(p, ['CASHIER']));
    const sim = new DaySim(content, state, plan, { tutorial: true });
    for (let i = 0; i < 400; i++) sim.step();
    expect(sim.queue).toHaveLength(1);
    expect(sim.orders).toHaveLength(0);
  });

  it('店長相關工作減少：同 seed 下有收銀店員，店長不用碰收銀台，接單數不減', () => {
    let clerkOrders = 0;
    let soloOrders = 0;
    for (let i = 0; i < 8; i++) {
      const run = (job?: ClerkJob) => {
        const { state, plan } = openingState(`w${i}`, (p) => {
          if (job) setClerks(p, [job]);
        });
        const sim = new DaySim(content, state, plan);
        let touched = 0;
        const bot = makeBot({ prep: true });
        sim.runUntilDone(20000, (s) => {
          bot(s);
          if (s.player.action?.target === 'CASHIER') touched++;
        });
        return { touched, accepted: sim.metrics.accepted };
      };
      const solo = run();
      const team = run('CASHIER');
      expect(solo.touched).toBeGreaterThan(0);
      expect(team.touched).toBe(0);
      clerkOrders += team.accepted;
      soloOrders += solo.accepted;
    }
    expect(clerkOrders).toBeGreaterThanOrEqual(soloOrders);
  });
});

describe('薪水與客流（GDD 17.2）', () => {
  it('時薪不低於最低工資 205 元；薪水是時薪乘上開店時數', () => {
    for (const s of Object.values(content.staff)) {
      expect(s.hourlyWage).toBeGreaterThanOrEqual(205);
      expect(s.wage).toBe(s.hourlyWage * content.economy.day.openHours);
    }
  });

  it('17.2：開局口碑起，請收銀或磨豆比不請多賺；客人最少時不划算', () => {
    const gain = (job: ClerkJob, reputation: number) => {
      let sum = 0;
      const n = 30;
      for (let i = 0; i < n; i++) {
        const profit = (job?: ClerkJob) => {
          const { state, plan } = openingState(`pay${i}`, (p) => {
            for (const id of ['BEAN', 'FRESH_MILK', 'TAKEOUT_CUP'] as const) p.purchase[id] = 24;
            if (job) setClerks(p, [job]);
          });
          state.reputation = reputation;
          const sim = new DaySim(content, state, plan);
          sim.runUntilDone(20000, makeBot({ prep: true }));
          return sim.report!.profit;
        };
        sum += profit(job) - profit();
      }
      return sum / n;
    };
    for (const job of ['CASHIER', 'GRIND'] as const) {
      expect(gain(job, 1)).toBeLessThan(-20 * DAY);
      expect(gain(job, 3)).toBeGreaterThan(5 * DAY);
      expect(gain(job, 5)).toBeGreaterThan(25 * DAY);
    }
  }, 30000);
});

describe('薪水與計畫', () => {
  it('薪水扣在利潤和現金，只扣一次；沒請就是 0', () => {
    const s = newSession('wage');
    setClerks(s.draft, ['FLOOR']);
    expect(s.confirmPlan(s.draft).ok).toBe(true);
    s.sim!.runUntilDone(20000, makeBot());
    const r = s.commitDay();
    expect(r.wage).toBe(2050); // 時薪 205 × 開店 10 小時
    expect(r.profit).toBe(r.revenue - r.cogs - r.waste - r.fixed - 2050);
    expect(r.cashEnd).toBe(r.cashStart + r.revenue - r.fixed - 2050);
    expect(s.draft.clerks).toEqual(['FLOOR']); // 隔天沿用，計畫頁可改
  });

  it('現金要留得下固定費加日薪；保底開店不能請人', () => {
    const { state } = openingState('cash');
    state.cash = 3000;
    const plan = { ...defaultPlan(content, state), purchase: { BEAN: 0, FRESH_MILK: 0, BOTTLED_MILK: 0, COOKIE: 0, TAKEOUT_CUP: 0 } };
    expect(checkPlan(content, state, plan).ok).toBe(true);
    const res = checkPlan(content, state, { ...plan, clerks: ['CASHIER'] });
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toContain('薪水');
    state.cash = 0;
    const sim = new DaySim(content, state, { ...plan, rescue: true, clerks: ['CASHIER'] });
    expect(sim.clerk).toBeNull();
  });

  it('重玩同一天可以換店員；營業途中重整仍是同一位', () => {
    const store = new MemoryStore();
    const s = newSession('swap', store);
    setClerks(s.draft, ['FLOOR']);
    s.confirmPlan(s.draft);
    const { session } = GameSession.resume(content, store, 'x');
    expect(session.sim!.clerk!.job).toBe('FLOOR');
    s.replayLatest();
    setClerks(s.draft, []);
    s.confirmPlan(s.draft);
    expect(s.sim!.clerk).toBeNull();
  });
});
