import { hashString, stream } from '../core/rng';
import { coachDef, economy, SLOTS } from './content';
import { comesOn } from './schedule';
import type { Booking, DayPlan, GameState, Lead, Member, SlotKind, SpaceKind } from './types';

/** 一天的預約表：誰在哪一格上課，誰約不到。 */
export class BookingSheet {
  readonly bookings: Booking[] = [];
  private seq = 0;
  constructor(readonly plan: DayPlan, readonly coachIds: string[], readonly day: number, readonly racks: number) {}

  kindAt(coachId: string, slot: number): SlotKind { return this.plan.schedule[coachId]?.[slot] ?? 'REST'; }
  at(coachId: string, slot: number): Booking | undefined { return this.bookings.find((b) => b.coachId === coachId && b.slot === slot); }
  load(coachId: string): number { return this.bookings.filter((b) => b.coachId === coachId).length; }
  private spaceLeft(slot: number, space: SpaceKind): boolean {
    return this.bookings.filter((b) => b.slot === slot && b.space === space).length < (space === 'RACK' ? this.racks : economy.space.FLOOR);
  }
  /** 這格要開團課的話，地板先留給團課。 */
  private groupHolds(slot: number): boolean { return this.coachIds.some((id) => this.kindAt(id, slot) === 'GROUP'); }
  private free(coachId: string, slot: number): boolean { return !this.at(coachId, slot) && this.load(coachId) < coachDef(coachId).maxLessons; }

  private pickSpace(slot: number, needsRack: boolean): SpaceKind | null {
    const floor = this.spaceLeft(slot, 'FLOOR') && !this.groupHolds(slot);
    if (needsRack) return this.spaceLeft(slot, 'RACK') ? 'RACK' : null;
    return floor ? 'FLOOR' : this.spaceLeft(slot, 'RACK') ? 'RACK' : null;
  }
  private push(b: Omit<Booking, 'id' | 'status'>): Booking {
    const full: Booking = { ...b, id: `b${this.day}-${++this.seq}`, status: 'WAIT' };
    this.bookings.push(full);
    return full;
  }

  /** 這位約不到，是不是只差一個深蹲架：前後一小時內有教練有空，但架子都被占了。 */
  blockedByRack(m: Pick<Member, 'kind' | 'needsRack' | 'prefSlot'>): boolean {
    if (m.kind !== 'PT' || !m.needsRack) return false;
    return [m.prefSlot, m.prefSlot + 1, m.prefSlot - 1].some((sl) => sl >= 0 && sl < SLOTS && !this.spaceLeft(sl, 'RACK')
      && this.coachIds.some((id) => this.kindAt(id, sl) === 'PT' && this.free(id, sl)));
  }

  tryMember(m: Pick<Member, 'id' | 'kind' | 'needsRack'>, slot: number): Booking | null {
    if (m.kind === 'GROUP') return this.joinGroup(slot, m.id, null);
    const ids = this.coachIds.filter((id) => this.kindAt(id, slot) === 'PT' && this.free(id, slot)).sort((a, b) => this.load(a) - this.load(b));
    const space = this.pickSpace(slot, m.needsRack);
    if (!ids[0] || !space) return null;
    return this.push({ slot, coachId: ids[0], kind: 'PT', space, memberIds: [m.id], leadIds: [] });
  }
  private joinGroup(slot: number, memberId: string | null, leadId: string | null): Booking | null {
    const coachId = this.coachIds.find((id) => this.kindAt(id, slot) === 'GROUP');
    if (!coachId) return null;
    let b = this.at(coachId, slot);
    if (!b) {
      if (!this.free(coachId, slot) || !this.spaceLeft(slot, 'FLOOR')) return null;
      b = this.push({ slot, coachId, kind: 'GROUP', space: 'FLOOR', memberIds: [], leadIds: [] });
    }
    if (b.memberIds.length + b.leadIds.length >= economy.groupMax) return null;
    if (memberId) b.memberIds.push(memberId);
    if (leadId) b.leadIds.push(leadId);
    return b;
  }
  tryLead(l: Lead, slot: number): Booking | null {
    if (l.kind === 'GROUP') return this.joinGroup(slot, null, l.id);
    const open = this.coachIds.filter((id) => this.free(id, slot));
    const coachId = open.find((id) => this.kindAt(id, slot) === 'TRIAL') ?? open.find((id) => this.kindAt(id, slot) === 'PT');
    const space = this.pickSpace(slot, false);
    if (!coachId || !space) return null;
    return this.push({ slot, coachId, kind: 'TRIAL', space, memberIds: [], leadIds: [l.id] });
  }
}

const around = (pref: number, reach: number, flip: boolean): number[] => {
  const out = [pref];
  for (let d = 1; d <= reach; d++) out.push(...(flip ? [pref - d, pref + d] : [pref + d, pref - d]));
  return out.filter((s) => s >= 0 && s < SLOTS);
};

/** 會員約課：可以接受前後一小時。連續沒約到的人先排，其他人照固定亂數。 */
export function bookMembers(s: Pick<GameState, 'members' | 'gameSeed' | 'racks'>, plan: DayPlan, coachIds: string[], day: number): { sheet: BookingSheet; wanted: Member[]; missed: Member[] } {
  const sheet = new BookingSheet(plan, coachIds, day, s.racks);
  const wanted = s.members.filter((m) => comesOn(m, day));
  const tie = (m: Member) => hashString(`${s.gameSeed}:${day}:${m.id}`);
  const order = [...wanted].sort((a, b) => b.missStreak - a.missStreak || tie(a) - tie(b));
  const missed: Member[] = [];
  // 先讓大家約自己習慣的那一格，再試前後一小時
  const left: Member[] = [];
  for (const m of order) if (!sheet.tryMember(m, m.prefSlot)) left.push(m);
  for (const m of left) {
    const ok = around(m.prefSlot, 1, tie(m) % 2 === 0).slice(1).some((sl) => sheet.tryMember(m, sl));
    if (!ok) missed.push(m);
  }
  return { sheet, wanted, missed };
}

/** 想體驗的新客比較有彈性，前後兩小時都可以。 */
export function bookLead(sheet: BookingSheet, l: Lead): Booking | null {
  for (const sl of around(l.prefSlot, 2, l.look % 2 === 0)) {
    const b = sheet.tryLead(l, sl);
    if (b) return b;
  }
  return null;
}

/** 照某一天會來的人排出建議課表。style 給測試用的固定打法。 */
export function suggestSchedule(s: GameState, coachIds: string[], day: number, style: 'mix' | 'pt' | 'group' = 'mix'): Record<string, SlotKind[]> {
  const come = s.members.filter((m) => comesOn(m, day));
  const ptWant = Array.from({ length: SLOTS }, (_, i) => come.filter((m) => m.kind === 'PT' && m.prefSlot === i).length);
  const near = (i: number) => ptWant[i]! + 0.45 * ((ptWant[i - 1] ?? 0) + (ptWant[i + 1] ?? 0));
  const eve = (i: number) => (i >= SLOTS - 4 ? 0.25 : 0);
  const out: Record<string, SlotKind[]> = Object.fromEntries(coachIds.map((id) => [id, Array.from({ length: SLOTS }, () => 'REST' as SlotKind)]));
  const used = Object.fromEntries(coachIds.map((id) => [id, 0])) as Record<string, number>;
  const max = economy.coach.maxOpenSlots;
  // 團課：先挑人最多的時段
  if (style !== 'pt') {
    const left = come.filter((m) => m.kind === 'GROUP');
    // 一班人少，就要多開幾班才坐得下；一班人多，沒湊到人就不划算
    const small = economy.groupMax <= 2;
    const quota = style === 'group' ? economy.coach.maxLessons : small ? 5 : 3;
    for (let n = 0; n < quota; n++) {
      let best = -1, bestN = 0;
      for (let i = 0; i < SLOTS; i++) {
        if (coachIds.some((id) => out[id]![i] === 'GROUP')) continue;
        const c = left.filter((m) => m.prefSlot === i).length + 0.5 * left.filter((m) => Math.abs(m.prefSlot - i) === 1).length + eve(i);
        if (c > bestN) { best = i; bestN = c; }
      }
      const need = style === 'group' ? 0.2 : n === 0 ? 1 : small ? 1 : 2.2;
      if (best < 0 || bestN < need) break;
      const id = [...coachIds].sort((a, b) => (coachDef(b).groupBonus - coachDef(a).groupBonus) || used[a]! - used[b]!)[0]!;
      out[id]![best] = 'GROUP';
      used[id]!++;
      const take = left.filter((m) => Math.abs(m.prefSlot - best) <= 1).sort((a, b) => Math.abs(a.prefSlot - best) - Math.abs(b.prefSlot - best)).slice(0, economy.groupMax);
      for (const t of take) left.splice(left.indexOf(t), 1);
    }
  }
  if (style !== 'group') {
    const cand = coachIds.flatMap((id, ci) => Array.from({ length: SLOTS }, (_, i) => ({ id, i, v: near(i) + eve(i) - ci * 0.9 })));
    cand.sort((a, b) => b.v - a.v || b.i - a.i);
    let trials = 0;
    for (const c of cand) {
      if (out[c.id]![c.i] !== 'REST' || used[c.id]! >= max) continue;
      // 場地排不下的就不開：深蹲架加上沒開團課時的地板
      const group = coachIds.some((id) => out[id]![c.i] === 'GROUP');
      const solo = coachIds.filter((id) => out[id]![c.i] === 'PT' || out[id]![c.i] === 'TRIAL').length;
      if (solo >= s.racks + (group ? 0 : economy.space.FLOOR)) continue;
      const quiet = c.v < 0.3;
      if (quiet && trials < 1) { out[c.id]![c.i] = 'TRIAL'; trials++; } else out[c.id]![c.i] = 'PT';
      used[c.id]!++;
    }
  }
  return out;
}

/** 今天會有幾位新客想來體驗，照口碑、廣告和會員介紹算。 */
export function rollLeads(s: GameState, plan: DayPlan, makeOne: (n: number, source: Lead['source']) => Lead): Lead[] {
  if (!plan.acceptNew) return [];
  const r = stream(s.gameSeed, `leads:${s.day}`);
  const poisson = (mean: number): number => { let k = 0, p = Math.exp(-mean), c = p; const u = r.next(); while (u > c && k < 20) { k++; p *= mean / k; c += p; } return k; };
  const walk = economy.leadsPerDay * (0.25 + 0.25 * s.reputation) * 0.85;
  const refer = s.members.filter((m) => m.habit >= 75).length * 0.03;
  const out: Lead['source'][] = [
    ...Array.from({ length: poisson(walk) }, () => 'WALK_IN' as const),
    ...Array.from({ length: poisson(refer) }, () => 'REFERRAL' as const),
    ...(plan.ad ? Array.from({ length: poisson((walk + refer) * economy.adBoost) }, () => 'AD' as const) : []),
  ];
  return out.map((src, i) => makeOne(i, src));
}
