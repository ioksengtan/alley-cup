import { describe, expect, it } from 'vitest';
import { DaySim, replayDay, type Command } from '../../src/core/simulation';
import { newMover, Traffic, type Mover } from '../../src/core/traffic';
import { makeBot } from '../../src/dev/bot';
import { cellOpen, loadContent } from '../../src/domain/content';
import { findPath, sameCell } from '../../src/domain/pathfinding';
import type { Cell, ClerkJob } from '../../src/domain/types';
import recipes from '../../content/recipes.json';
import stock from '../../content/stock.json';
import stations from '../../content/stations.json';
import customers from '../../content/customers.json';
import economy from '../../content/economy.json';
import map from '../../content/map_initial.json';
import staff from '../../content/staff.json';
import { cand, content, openingState } from '../helpers/fixtures';

const m = content.map;

describe('內場與外場', () => {
  it('客人從入口走不到內場、出入口和補貨區；店長每一站都走得到', () => {
    const guest = (c: Cell) => cellOpen(m, c, false);
    const inner: Cell[] = [];
    m.zones.forEach((row, y) => row.forEach((z, x) => z !== 'FRONT' && inner.push({ x, y })));
    for (const c of inner) expect(findPath(m.door, [c], guest, m.width, m.height), `${c.x},${c.y}`).toBeNull();
    for (const [id, s] of Object.entries(m.stations)) {
      expect(findPath(m.spawn, s.access, (c) => cellOpen(m, c, true), m.width, m.height), id).not.toBeNull();
    }
  });

  it('內外場只能走出入口：把出入口封起來，店長就出不去', () => {
    const gates = new Set<string>();
    m.zones.forEach((row, y) => row.forEach((z, x) => z === 'GATE' && gates.add(`${x},${y}`)));
    expect(gates.size).toBe(1);
    const closed = (c: Cell) => cellOpen(m, c, true) && !gates.has(`${c.x},${c.y}`);
    expect(findPath(m.spawn, [m.door], closed, m.width, m.height)).toBeNull();
    expect(findPath(m.spawn, [m.door], (c) => cellOpen(m, c, true), m.width, m.height)).not.toBeNull();
  });

  it('載入時會擋掉有問題的格局：檯面有缺口、客人會被圍住', () => {
    const raw = () => structuredClone({ recipes, stock, stations, customers, economy, map, staff }) as unknown as Parameters<typeof loadContent>[0] & {
      map: { zones: string[]; queueCells: number[][] };
    };
    const gap = raw();
    gap.map.zones[4] = '#GCCCFCCC#'; // 檯面中間開一個洞
    expect(() => loadContent(gap)).toThrow(/直接通到外場/);
    const boxed = raw();
    boxed.map.queueCells = [[8, 5], [8, 6], [7, 5], [7, 6], [6, 5], [6, 6]];
    expect(() => loadContent(boxed)).toThrow(/會被圍住/);
  });

  it('出餐和結帳都隔著檯面：操作格在內場，客人站的格子在外場', () => {
    for (const id of ['SERVE', 'CASHIER', 'WASH'] as const) {
      for (const a of m.stations[id].access) expect(m.zones[a.y]![a.x], id).toBe('INNER');
    }
    for (const c of [...m.queueCells, ...m.pickupCells]) expect(m.zones[c.y]![c.x]).toBe('FRONT');
  });
});

/** 小場地：只測兩三個人怎麼讓路。rows 裡 # 是牆。 */
function arena(rows: string[], people: { id: string; at: Cell; goal: Cell }[]) {
  const movers = people.map((p) => newMover(p.id, p.at));
  const goal = (mv: Mover) => people[movers.indexOf(mv)]!.goal;
  const traffic = new Traffic({
    width: rows[0]!.length,
    height: rows.length,
    movers: () => movers,
    passable: (_, c) => rows[c.y]?.[c.x] === '.',
    priority: (mv) => movers.indexOf(mv),
    settled: () => false,
    extraCost: () => 0,
    canYield: () => true,
  });
  const run = (max = 1200) => {
    const arrived = new Set<Mover>();
    for (let t = 0; t < max; t++) {
      for (const mv of movers) if (traffic.advance(mv, [goal(mv)], 0.15, t) === 'arrived') arrived.add(mv);
      const seen = new Set<string>();
      for (const mv of movers) {
        for (const c of Traffic.cells(mv)) {
          const k = `${c.x},${c.y}`;
          if (seen.has(k)) throw new Error(`tick ${t} 重疊在 ${k}`);
          seen.add(k);
        }
      }
      if (movers.every((mv) => sameCell(mv.cell, goal(mv)) && mv.progress === 0)) return t;
    }
    return -1;
  };
  return { run };
}

describe('人與人不能穿過', () => {
  it('兩格寬的通道迎面：各走一邊，都會到', () => {
    const a = arena(['######', '#....#', '#....#', '######'], [
      { id: 'A', at: { x: 1, y: 1 }, goal: { x: 4, y: 1 } },
      { id: 'B', at: { x: 4, y: 1 }, goal: { x: 1, y: 1 } },
    ]);
    expect(a.run()).toBeGreaterThan(0);
  });

  it('一格寬的出入口迎面：優先順序低的退開讓路，兩個都過得去', () => {
    const rows = ['#######', '#..#..#', '#.....#', '#..#..#', '#######'];
    const a = arena(rows, [
      { id: 'A', at: { x: 1, y: 2 }, goal: { x: 5, y: 2 } },
      { id: 'B', at: { x: 5, y: 2 }, goal: { x: 1, y: 2 } },
    ]);
    expect(a.run()).toBeGreaterThan(0);
    // 已經走到窄道裡才碰頭
    const long = ['#########', '#..###..#', '#.......#', '#..###..#', '#########'];
    const b = arena(long, [
      { id: 'A', at: { x: 3, y: 2 }, goal: { x: 7, y: 2 } },
      { id: 'B', at: { x: 5, y: 2 }, goal: { x: 1, y: 2 } },
    ]);
    expect(b.run()).toBeGreaterThan(0);
  });

  it('相鄰兩人要對調位置：不會互穿，旁邊有空位就能完成', () => {
    const a = arena(['####', '#..#', '#..#', '####'], [
      { id: 'A', at: { x: 1, y: 1 }, goal: { x: 2, y: 1 } },
      { id: 'B', at: { x: 2, y: 1 }, goal: { x: 1, y: 1 } },
    ]);
    expect(a.run()).toBeGreaterThan(0);
  });

  it('窄道裡前後兩人對上一人：後面的人也會跟著退', () => {
    const rows = ['##########', '#..####..#', '#........#', '#..####..#', '##########'];
    const a = arena(rows, [
      { id: 'A', at: { x: 3, y: 2 }, goal: { x: 8, y: 2 } },
      { id: 'B', at: { x: 4, y: 2 }, goal: { x: 1, y: 2 } },
      { id: 'C', at: { x: 5, y: 2 }, goal: { x: 1, y: 1 } },
    ]);
    expect(a.run()).toBeGreaterThan(0);
  });

  it('店長站在取餐區最裡面、三面都是等餐的客人：第四位會先退開讓店長出來', () => {
    const { state, plan } = openingState('box');
    const sim = new DaySim(content, state, plan);
    sim.candidates = Array.from({ length: 4 }, (_, i) => cand(`W${i}`, { arriveTick: i * 40, segment: 'STUDENT', product: 'DR01', dineInRoll: 1 }));
    const waiting = () => sim.customers.filter((c) => c.state === 'WAIT_PICKUP').length;
    const served = () => {
      if (sim.cashierState() === 'ok' && sim.player.tasks.length === 0 && !sim.player.action) sim.enqueue({ type: 'INTERACT', target: 'CASHIER' });
    };
    while (waiting() < 2) {
      served();
      sim.step();
    }
    // 直接把店長放到最後一個取餐位，模擬他剛好停在那裡
    sim.player.cell = { ...m.pickupCells[3]! };
    sim.player.path = [];
    sim.player.progress = 0;
    sim.player.tasks = [];
    sim.player.action = null;
    // 後兩位直接接單
    for (const want of [3, 4]) {
      let n = 0;
      while (waiting() < want && n++ < 900) {
        if (sim.cashierState() === 'ok') (sim as unknown as { processCashier(): void }).processCashier();
        sim.step();
        expectNoOverlap(sim);
      }
      expect(waiting()).toBe(want);
    }
  });

  it('排在隊伍中間的客人不等了：從旁邊通道離開，不穿過前後的人', () => {
    const { state, plan } = openingState('leave');
    const sim = new DaySim(content, state, plan);
    sim.candidates = Array.from({ length: 6 }, (_, i) => cand(`Q${i}`, { arriveTick: i * 30, segment: i === 2 ? 'OFFICE' : 'STUDENT', product: 'DR01' }));
    let gone = -1;
    for (let i = 0; i < 2600 && gone < 0; i++) {
      sim.step();
      expectNoOverlap(sim);
      if (!sim.customer('Q2') && sim.metrics.lost.queue_timeout === 1) gone = sim.tick;
    }
    expect(gone).toBeGreaterThan(0);
    expect(sim.queue).toEqual(['Q0', 'Q1', 'Q3', 'Q4', 'Q5']);
  });
});

function expectNoOverlap(sim: DaySim): void {
  const seen = new Map<string, string>();
  for (const mv of sim.movers()) {
    for (const c of Traffic.cells(mv)) {
      const k = `${c.x},${c.y}`;
      const o = seen.get(k);
      if (o) throw new Error(`tick ${sim.tick}：${o} 和 ${mv.id} 都在 ${k}`);
      seen.set(k, mv.id);
    }
  }
}

/** 整天每個 tick 檢查：沒有人同格、客人不進內場、沒有人被擋住太久。 */
function watchDay(seed: string, clerk: ClerkJob | undefined, drive: (s: DaySim) => void): DaySim {
  const { state, plan } = openingState(seed, (p) => {
    if (clerk) p.clerk = clerk;
  });
  state.reputation = 5; // 客人最多的情況
  const sim = new DaySim(content, state, plan);
  let worst = 0;
  while (sim.phase !== 'DONE') {
    drive(sim);
    sim.step();
    expectNoOverlap(sim);
    for (const c of sim.customers) if (m.zones[c.cell.y]![c.cell.x] !== 'FRONT') throw new Error(`${c.id} 跑進 ${m.zones[c.cell.y]![c.cell.x]}`);
    for (const mv of sim.movers()) {
      const waitingForGoods = 'state' in mv && mv.state === 'TO_SHELF';
      if (!waitingForGoods) worst = Math.max(worst, mv.blockedTicks);
    }
  }
  expect(worst / 20, `${seed} ${clerk ?? '無店員'} 最久被擋幾秒`).toBeLessThan(12);
  return sim;
}

describe('整天自動跑：沒有人重疊、沒有人卡死', () => {
  const jobs: (ClerkJob | undefined)[] = [undefined, 'CASHIER', 'CLEAN', 'RESTOCK', 'GRIND', 'STEAM'];
  for (const job of jobs) {
    it(`${job ? content.staff[job].name + '店員' : '沒有店員'}：6 個 seed`, () => {
      for (let i = 0; i < 6; i++) {
        const sim = watchDay(`day-${i}`, job, makeBot({ prep: i % 2 === 1 }));
        // 打烊時沒有人還停在店裡出不去
        expect(sim.report).not.toBeNull();
      }
    }, 60000);
  }

  it('店長亂走、站在通道發呆也不會把店卡死；同一串指令重播結果相同', () => {
    for (let i = 0; i < 6; i++) {
      let r = i * 7919 + 1;
      const rnd = () => (r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const bot = makeBot();
      let n = 0;
      const sim = watchDay(`wander-${i}`, i % 2 ? 'CLEAN' : 'CASHIER', (s) => {
        n++;
        const cell = { x: 1 + Math.floor(rnd() * 8), y: 1 + Math.floor(rnd() * 10) };
        const cmd: Command = { type: 'MOVE', cell };
        if (n % 60 === 0) s.enqueue(cmd);
        else if (i % 3 === 0) bot(s);
      });
      const again = replayDay(content, sim.opening, sim.plan, sim.commandLog);
      expect(again.report).toEqual(sim.report);
      expect(again.result!.lots).toEqual(sim.result!.lots);
    }
  }, 60000);
});
