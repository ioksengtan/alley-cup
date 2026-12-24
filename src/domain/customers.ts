import { secToTicks } from '../core/game_clock';
import { stream } from '../core/rng';
import type { Content, PacingPhase } from './content';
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

/**
 * 尖峰多出來的候選客（GDD 5 沒有，2026-12-24 依使用者要求加）：跟著口碑走，
 * 只加在尖峰段，平穩和收尾的客人不變。
 */
export function rushExtraCandidates(content: Content, reputation: number): number {
  const d = content.customers.demand;
  return Math.max(0, Math.round(d.rushExtraPerStar * (reputation - d.rushExtraFrom)));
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

/**
 * 把 [0,1) 的亂數依營業節奏的密度，映到 [w0, w1] 這段營業進度上（反函數取樣）。
 * 同一個亂數永遠落在同一個時間，所以 seed 重播不受影響。
 */
export function paceSample(pacing: readonly PacingPhase[], w0: number, w1: number, u: number): number {
  const parts: { a: number; b: number; mass: number }[] = [];
  let start = 0;
  for (const ph of pacing) {
    const a = Math.max(start, w0);
    const b = Math.min(ph.until, w1);
    if (b > a) parts.push({ a, b, mass: (b - a) * ph.weight });
    start = ph.until;
  }
  const total = parts.reduce((s, p) => s + p.mass, 0);
  if (total <= 0) return w0 + (w1 - w0) * u;
  let r = u * total;
  for (const p of parts) {
    if (r <= p.mass) return p.a + (p.b - p.a) * (r / p.mass);
    r -= p.mass;
  }
  return w1;
}

/** 目前營業進度所在的節奏段。 */
export function pacePhase(pacing: readonly PacingPhase[], progress: number): PacingPhase {
  return pacing.find((p) => progress < p.until) ?? pacing[pacing.length - 1]!;
}

export function generateCandidates(
  content: Content,
  daySeed: string,
  count: number,
  serviceSec: number,
  rushExtra = 0,
): Candidate[] {
  const base = drawCandidates(content, daySeed, 'candidates', 'C', count, serviceSec);
  if (rushExtra <= 0) return base;
  // 尖峰加客用另一條亂數，原本那批客人的時間和口味完全不變
  const i = content.customers.pacing.findIndex((p) => p.id === 'RUSH');
  const rush = content.customers.pacing[i];
  if (!rush) return base;
  const from = i === 0 ? 0 : content.customers.pacing[i - 1]!.until;
  const extra = drawCandidates(content, daySeed, 'rush', 'R', rushExtra, serviceSec, [from, rush.until]);
  return [...base, ...extra].sort(byArrival);
}

const byArrival = (a: Candidate, b: Candidate): number => a.arriveTick - b.arriveTick || (a.id < b.id ? -1 : 1);

function drawCandidates(
  content: Content,
  daySeed: string,
  streamName: string,
  prefix: string,
  count: number,
  serviceSec: number,
  within: readonly [number, number] = [0, 1],
): Candidate[] {
  const rngCount = stream(daySeed, streamName);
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
    const w0 = Math.max(seg.window[0], within[0]);
    const w1 = Math.min(seg.window[1], within[1]);
    // 來客時間：在客群的時段內，依「平穩→尖峰→收尾」節奏分布
    const sec = 2 + paceSample(content.customers.pacing, w0, w1, t) * (spawnEnd - 2);
    list.push({
      id: `${prefix}${i + 1}`,
      arriveTick: secToTicks(sec),
      segment,
      product,
      acceptRoll,
      dineInRoll,
      takeoutRoll,
      substituteRoll,
    });
  }
  return list.sort(byArrival);
}

/** 各品項預估需求（已含價格接受率），給打烊預報與建議進貨用。 */
export function expectedDemandByProduct(
  content: Content,
  reputation: number,
  lattePrice: number,
): Record<ProductId, number> {
  const n = expectedCandidates(content, reputation) + rushExtraCandidates(content, reputation);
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
