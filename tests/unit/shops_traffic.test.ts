import { describe, expect, it } from 'vitest';
import { DaySim } from '../../src/core/simulation';
import { Traffic } from '../../src/core/traffic';
import { makeBot } from '../../src/dev/bot';
import { cellOpen } from '../../src/domain/content';
import { findPath } from '../../src/domain/pathfinding';
import { ALL_SHOPS, JOBS, setClerks, shopContent } from '../../src/domain/shop';
import type { ClerkJob, UpgradeId } from '../../src/domain/types';
import { content, openingState } from '../helpers/fixtures';

/** 0 到 max 位店員的所有組合。 */
function teams(max: number): ClerkJob[][] {
  return Array.from({ length: 1 << JOBS.length }, (_, mask) => JOBS.filter((_, i) => mask & (1 << i))).filter((t) => t.length <= max);
}

/** 整天每個 tick 檢查：沒有人同格、客人不進內場；回傳最久被擋幾秒。 */
function watch(shop: UpgradeId[], team: ClerkJob[], seed: string): number {
  const { state, plan } = openingState(seed, (p) => setClerks(p, team), (s) => {
    s.upgrades = shop.map((id) => ({ id, day: 0 }));
    s.cash = 1_000_000;
    s.day = 2;
    s.reputation = 5; // 客人最多的情況
    s.ad = { id: 'FOODIE', boughtDay: 2, daysDone: 0, factor: 1 };
  });
  const sim = new DaySim(content, state, plan);
  const zones = sim.content.map.zones;
  const bot = makeBot({ prep: true });
  let worst = 0;
  while (sim.phase !== 'DONE') {
    if (sim.tick > 12000) throw new Error('一天跑不完');
    bot(sim);
    sim.step();
    const seen = new Map<string, string>();
    for (const mv of sim.movers()) {
      for (const c of Traffic.cells(mv)) {
        const k = `${c.x},${c.y}`;
        if (seen.has(k)) throw new Error(`tick ${sim.tick}：${seen.get(k)} 和 ${mv.id} 都在 ${k}`);
        seen.set(k, mv.id);
      }
      if (!('state' in mv && mv.state === 'TO_SHELF')) worst = Math.max(worst, mv.blockedTicks);
    }
    for (const c of sim.customers) if (zones[c.cell.y]![c.cell.x] !== 'FRONT') throw new Error(`${c.id} 跑進內場`);
  }
  return worst / 20;
}

describe('每種店面 × 每種班表：沒有人重疊、沒有人卡死', () => {
  for (const shop of ALL_SHOPS) {
    const c = shopContent(content, shop);
    it(`${shop.join('+') || '原店'}：每一站店長都走得到，0～${c.shop.maxClerks} 位店員各跑一天（打廣告、口碑滿）`, () => {
      const m = c.map;
      for (const [id, s] of Object.entries(m.stations)) {
        expect(findPath(m.spawn, s.access, (x) => cellOpen(m, x, true), m.width, m.height), id).not.toBeNull();
      }
      teams(c.shop.maxClerks).forEach((team, i) => {
        expect(watch(shop, team, `t${i}`), `${team.join('+') || '無店員'} 最久被擋幾秒`).toBeLessThan(12);
      });
    }, 60000);
  }
});
