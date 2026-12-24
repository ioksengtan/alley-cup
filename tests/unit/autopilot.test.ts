import { describe, expect, it } from 'vitest';
import { Autopilot, RESUME_SEC } from '../../src/core/autopilot';
import { DaySim, type Command } from '../../src/core/simulation';
import { GameSession } from '../../src/core/session';
import { secToTicks } from '../../src/core/game_clock';
import { autoPlan, checkPlan } from '../../src/domain/daily_plan';
import { inventoryValue, makeLot } from '../../src/domain/inventory';
import type { ClerkJob } from '../../src/domain/types';
import { MemoryStore } from '../../src/persistence/save_store';
import { content, openingState, runUntil } from '../helpers/fixtures';

function auto(): Autopilot {
  const a = new Autopilot();
  a.on = true;
  return a;
}
const drive = (a: Autopilot) => (sim: DaySim) => {
  const cmd = a.update(sim);
  if (cmd) sim.enqueue(cmd);
};

describe('自動營業', () => {
  it('完全不碰畫面：12 個 seed 從教學開始連開三天，不卡住、不破產、每天都有賣', () => {
    for (let i = 0; i < 12; i++) {
      const s = new GameSession(content, new MemoryStore(), `auto${i}`);
      for (let day = 1; day <= 3; day++) {
        const plan = autoPlan(content, s.state);
        expect(plan.clerk).toBeUndefined(); // 不會自己替玩家請人
        expect(plan.lattePrice).toBe(content.recipes.DR02.basePrice);
        expect(s.confirmPlan(plan)).toEqual({ ok: true });
        const sim = s.sim!;
        const a = auto();
        let still = 0;
        let mark = '';
        let longest = 0;
        sim.runUntilDone(20000, (x) => {
          drive(a)(x);
          // 有單要做卻一直沒動作，就是卡住
          const now = `${x.player.cell.x},${x.player.cell.y},${x.player.action?.startTick ?? ''},${x.held?.id ?? ''}`;
          const work = x.orders.some((o) => o.status === 'ACCEPTED') || x.queue.length > 0;
          still = work && now === mark ? still + 1 : 0;
          mark = now;
          longest = Math.max(longest, still);
        });
        expect(sim.phase).toBe('DONE');
        expect(longest).toBeLessThan(secToTicks(12));
        const r = s.commitDay();
        expect(r.metrics.delivered).toBeGreaterThan(3);
        expect(r.profit).toBeGreaterThan(0);
        expect(s.state.cash).toBeGreaterThan(0);
        if (day === 1) expect(s.state.tutorialDone).toBe(true); // 教學由自動模式示範走完
        s.goToPlan();
      }
    }
  }, 30000);

  it('玩家一下指令就讓開，手上的東西和待辦照舊，停手後才接回', () => {
    const { state, plan } = openingState('take');
    const sim = new DaySim(content, state, plan);
    const a = auto();
    runUntil(sim, (x) => x.held?.kind === 'GROUNDS', 4000, drive(a));
    const item = sim.held!.id;
    a.takeOver(sim);
    sim.enqueue({ type: 'MOVE', cell: { x: 7, y: 2 } });
    sim.enqueue({ type: 'INTERACT', target: 'HOLD' });
    let sent = 0;
    const from = sim.tick;
    runUntil(sim, (x) => a.resumeIn(x) === 0 && x.tick > from + 5, 2000, (x) => {
      const cmd = a.update(x);
      if (cmd) sent++;
      if (a.resumeIn(x) > 0) expect(cmd).toBeNull();
    });
    expect(sent).toBe(0);
    expect(sim.hold).toContain(item); // 玩家的待辦做完了，咖啡粉還在
    expect(sim.tick - from).toBeGreaterThan(secToTicks(RESUME_SEC));
    runUntil(sim, (x) => x.completedCount > 0, 4000, drive(a));
    expect(sim.completedCount).toBeGreaterThan(0);
  });

  it('營業中多次開關、隨機插手：東西不會憑空消失，帳平，同一串指令重播結果相同', () => {
    for (const clerk of [undefined, 'CASHIER', 'GRIND', 'STEAM'] as (ClerkJob | undefined)[]) {
      const { state, plan } = openingState(`mix-${clerk}`, (p) => clerk && (p.clerk = clerk));
      const sim = new DaySim(content, structuredClone(state), plan);
      const a = auto();
      const log: { tick: number; cmd: Command }[] = [];
      const send = (cmd: Command) => {
        log.push({ tick: sim.tick, cmd });
        sim.enqueue(cmd);
      };
      let n = 0;
      let r = 7;
      const rnd = (k: number) => (r = (r * 1103515245 + 12345) & 0x7fffffff) % k;
      sim.runUntilDone(20000, () => {
        n++;
        if (n % 700 === 0) a.on = !a.on;
        if (n % 700 === 350) a.on = true;
        if (n % 230 === 0) {
          a.takeOver(sim);
          send(rnd(2) ? { type: 'MOVE', cell: { x: 1 + rnd(8), y: 2 } } : { type: 'INTERACT', target: (['GRINDER', 'HOLD', 'SERVE', 'STORAGE'] as const)[rnd(4)]! });
        }
        const cmd = a.update(sim);
        if (cmd) send(cmd);
      });
      expect(sim.phase).toBe('DONE');
      const rep = sim.report!;
      expect(rep.profit).toBe(rep.revenue - rep.cogs - rep.waste - rep.fixed - (rep.wage ?? 0));
      expect(inventoryValue(state.lots) - rep.cogs - rep.waste).toBe(inventoryValue(sim.result!.lots));
      const again = new DaySim(content, structuredClone(state), plan);
      let k = 0;
      again.runUntilDone(20000, () => {
        while (log[k]?.tick === again.tick) again.enqueue(log[k++]!.cmd);
      });
      expect(again.report).toEqual(rep);
    }
  });

  it('關著的時候什麼都不做；手上的飲料沒地方放太久會丟掉，不會卡一整天', () => {
    const { state, plan } = openingState('stuck');
    const sim = new DaySim(content, state, plan);
    expect(new Autopilot().update(sim)).toBeNull();
    // 置物檯放滿、手上又拿著拿鐵，沒有拿鐵單
    runUntil(sim, (x) => x.phase === 'SERVICE');
    const put = (kind: 'GROUNDS' | 'LATTE', id: string) => {
      sim.items[id] = { id, kind, cost: 1, bonusStations: 0, penalty: 0, heldTicks: 0 };
      return id;
    };
    sim.hold.splice(0, 3, put('GROUNDS', 'h1'), put('GROUNDS', 'h2'), put('GROUNDS', 'h3'));
    sim.player.heldItemId = put('LATTE', 'h4');
    sim.candidates.length = 0;
    const a = auto();
    runUntil(sim, (x) => !x.held, 1200, drive(a));
    expect(sim.held).toBeNull();
  });
});

describe('自動營業的隔天計畫', () => {
  it('沿用玩家上次的店員和拿鐵價；錢不夠先不請人、再少進貨', () => {
    const s = new GameSession(content, new MemoryStore(), 'plan');
    s.state.day = 2;
    s.state.lastPlan = { day: 1, lattePrice: 95, purchase: { BEAN: 0, FRESH_MILK: 0, BOTTLED_MILK: 0, COOKIE: 0, TAKEOUT_CUP: 0 }, rescue: false, clerk: 'GRIND' }; // 0.6.0 的計畫只有一位
    s.state.lots = [makeLot('B', 'BEAN', 5, 240, 1, 30)];
    const rich = autoPlan(content, s.state);
    expect(rich).toMatchObject({ clerks: ['GRIND'], roster: ['GRIND'], lattePrice: 95, rescue: false });
    for (let cash = 0; cash <= 14000; cash += 140) {
      s.state.cash = cash;
      const p = autoPlan(content, s.state);
      expect(checkPlan(content, s.state, p).ok).toBe(true);
      expect(p.rescue).toBe(cash < content.economy.fixedCostPerDay);
      if (p.rescue) expect(p.clerks).toEqual([]);
      expect(p.roster).toEqual(['GRIND']); // 班表留著，有錢了自動回來
    }
  });

  it('從快沒錢開始連跑 6 天也不會卡住或變負的', () => {
    for (const cash of [0, 1200, 1700, 4000]) {
      const s = new GameSession(content, new MemoryStore(), `poor${cash}`);
      s.state.tutorialDone = true;
      s.state.cash = cash;
      s.state.day = 2;
      for (let d = 0; d < 6; d++) {
        expect(s.confirmPlan(autoPlan(content, s.state))).toEqual({ ok: true });
        s.sim!.runUntilDone(20000, drive(auto()));
        s.commitDay();
        expect(s.state.cash).toBeGreaterThanOrEqual(0);
        s.goToPlan();
      }
    }
  }, 20000);
});
