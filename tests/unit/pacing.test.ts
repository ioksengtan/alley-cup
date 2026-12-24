import { describe, expect, it } from 'vitest';
import { TICKS_PER_SEC } from '../../src/core/game_clock';
import { generateCandidates, paceSample, rushExtraCandidates } from '../../src/domain/customers';
import { content } from '../helpers/fixtures';

describe('營業節奏：平穩、尖峰、收尾', () => {
  it('反函數取樣落在視窗內、單調遞增', () => {
    const p = content.customers.pacing;
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const x = paceSample(p, 0, 1, i / 100);
      expect(x).toBeGreaterThanOrEqual(prev);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      prev = x;
    }
  });

  it('尖峰加客：只多在尖峰，原本那批客人的時間和口味完全不變；口碑越高加越多，保底不加', () => {
    expect([1, 3, 5].map((r) => rushExtraCandidates(content, r))).toEqual([0, 5, 10]);
    const serviceSec = content.economy.serviceSec;
    const spawnEnd = serviceSec * content.customers.demand.spawnEndFraction;
    const [steady, rush] = content.customers.pacing;
    for (let i = 0; i < 20; i++) {
      const base = generateCandidates(content, `rush-${i}`, 18, serviceSec);
      const more = generateCandidates(content, `rush-${i}`, 18, serviceSec, 5);
      expect(more.filter((c) => c.id.startsWith('C'))).toEqual(base);
      const extra = more.filter((c) => c.id.startsWith('R'));
      expect(extra).toHaveLength(5);
      for (const c of extra) {
        const sec = c.arriveTick / TICKS_PER_SEC;
        expect(sec).toBeGreaterThanOrEqual(2 + steady!.until * (spawnEnd - 2) - 0.1);
        expect(sec).toBeLessThanOrEqual(2 + rush!.until * (spawnEnd - 2) + 0.1);
      }
    }
  });

  it('20 個 seed 平均：尖峰每分鐘來客 > 平穩 > 收尾；總客數不變', () => {
    const serviceSec = content.economy.serviceSec;
    const spawnEnd = serviceSec * content.customers.demand.spawnEndFraction;
    const [steady, rush] = content.customers.pacing;
    const toSec = (x: number) => 2 + x * (spawnEnd - 2);
    const bounds = [0, toSec(steady!.until), toSec(rush!.until), serviceSec];
    const counts = [0, 0, 0];
    for (let i = 0; i < 20; i++) {
      const list = generateCandidates(content, `pace-${i}`, 18, serviceSec);
      expect(list).toHaveLength(18);
      for (const c of list) {
        const sec = c.arriveTick / TICKS_PER_SEC;
        const k = sec < bounds[1]! ? 0 : sec < bounds[2]! ? 1 : 2;
        counts[k]!++;
      }
    }
    const rate = counts.map((n, k) => n / (bounds[k + 1]! - bounds[k]!));
    expect(rate[1]).toBeGreaterThan(rate[0]!);
    expect(rate[0]).toBeGreaterThan(rate[2]!);
  });
});
