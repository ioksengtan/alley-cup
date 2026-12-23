import { secToTicks } from '../core/game_clock';
import { stream } from '../core/rng';
import type { Content } from './content';
import type { ProductId, SegmentId, SegmentSpec, Tick } from './types';

/** 預先產生的候選到店客；與售價無關，所以改價不會改變客流序列。 */
export interface Candidate {
  id: string;
  arriveTick: Tick;
  segment: SegmentId;
  product: ProductId;
  acceptRoll: number;
  dineInRoll: number;
  takeoutRoll: number;
  substituteRoll: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function expectedCandidates(content: Content, reputation: number): number {
  const d = content.customers.demand;
  return clamp(Math.round(d.B * (0.75 + 0.08 * reputation)), d.min, d.cap);
}

/** 價格接受機率 A = clamp(0.85 − k×(P/Pref − 1), 0.05, 1)。 */
export function acceptanceProbability(content: Content, k: number, price: number, refPrice: number): number {
  const a = content.customers.acceptance;
  return clamp(a.base - k * (price / refPrice - 1), a.min, a.max);
}

export function segmentById(content: Content, id: SegmentId): SegmentSpec {
  const s = content.segments.find((x) => x.id === id);
  if (!s) throw new Error(`Unknown segment ${id}`);
  return s;
}

export function generateCandidates(
  content: Content,
  daySeed: string,
  count: number,
  serviceSec: number,
): Candidate[] {
  const rngCount = stream(daySeed, 'candidates');
  const spawnEnd = serviceSec * content.customers.demand.spawnEndFraction;
  const weights = Object.fromEntries(content.segments.map((s) => [s.id, s.weight])) as Record<SegmentId, number>;
  const list: Candidate[] = [];
  for (let i = 0; i < count; i++) {
    // 每位候選客固定抽同樣次數，序列穩定。
    const segment = rngCount.pickWeighted(weights);
    const seg = segmentById(content, segment);
    const t = rngCount.next();
    const product = rngCount.pickWeighted(seg.prefs as Record<ProductId, number>);
    const acceptRoll = rngCount.next();
    const dineInRoll = rngCount.next();
    const takeoutRoll = rngCount.next();
    const substituteRoll = rngCount.next();
    const [w0, w1] = seg.window;
    const sec = 2 + (w0 + (w1 - w0) * t) * (spawnEnd - 2);
    list.push({
      id: `C${i + 1}`,
      arriveTick: secToTicks(sec),
      segment,
      product,
      acceptRoll,
      dineInRoll,
      takeoutRoll,
      substituteRoll,
    });
  }
  list.sort((a, b) => a.arriveTick - b.arriveTick || (a.id < b.id ? -1 : 1));
  return list;
}

/** 各品項預估需求（已含價格接受率），給打烊預報與建議進貨用。 */
export function expectedDemandByProduct(
  content: Content,
  reputation: number,
  lattePrice: number,
): Record<ProductId, number> {
  const n = expectedCandidates(content, reputation);
  const totalW = content.segments.reduce((s, x) => s + x.weight, 0);
  const out: Record<ProductId, number> = { DR01: 0, DR02: 0, RET01: 0, RET02: 0 };
  for (const seg of content.segments) {
    const share = (n * seg.weight) / totalW;
    const prefTotal = Object.values(seg.prefs).reduce((s, v) => s + (v ?? 0), 0);
    for (const [pid, w] of Object.entries(seg.prefs) as [ProductId, number][]) {
      const recipe = content.recipes[pid];
      const price = pid === 'DR02' ? lattePrice : recipe.basePrice;
      const a = acceptanceProbability(content, seg.k, price, recipe.basePrice);
      out[pid] += share * (w / prefTotal) * a;
    }
  }
  return out;
}
