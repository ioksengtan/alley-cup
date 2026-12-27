import { stream } from '../core/rng';
import { BASE_PER_DAY, coachDef, economy, FIXED_PER_DAY, SLOTS } from './content';
import { BookingSheet, bookLead, bookMembers, rollLeads } from './booking';
import { Ledger } from './ledger';
import { cardSaving, deferredOf, makeLead, memberFromLead, offerTotal, owedLessons, pickOffer, usableCash, type CardOffer } from './members';
import { nextReputation, scoreFromSatisfaction } from './reputation';
import { effectivePlan, needsRescue } from './schedule';
import type { Booking, DayReport, GameState, Lead, LeaveReason, Member, Money } from './types';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

const PT_GAIN = 6;
/** 團課一堂課長多少習慣：人越少，教練顧得越仔細。六個人是 3.5，兩個人是 5.5。 */
export const groupGain = (heads: number): number => Math.max(3, PT_GAIN - 0.5 * (heads - 1));

/**
 * 一天的規則和帳，跟現場走路完全分開：
 * 課一格一格結束時呼叫 completeSlot，收店時呼叫 close。
 * 現場演不演、有沒有塞車都不會改變錢和會員，所以同一天重跑結果一樣。
 */
export class DayEngine {
  readonly state: GameState;
  readonly ledger: Ledger;
  readonly sheet: BookingSheet;
  readonly wanted: Member[];
  readonly missed: Member[];
  readonly leads: Lead[];
  readonly lostLeads: Lead[] = [];
  readonly rescue: boolean;
  /** 今天提醒過動作的會員、招呼過的新客、喘過氣的教練。 */
  readonly tipped = new Set<string>();
  readonly greeted = new Set<string>();
  readonly rested = new Set<string>();
  readonly asked = new Map<string, 'YES' | 'NO'>();
  report: DayReport | null = null;
  private taught: Record<string, number> = {};
  private coachValue: Record<string, Money> = {};
  private satisfaction: number[] = [];
  private joined: DayReport['joined'] = [];
  private left: DayReport['left'] = [];
  private renewed: string[] = [];
  private renewedSize: number[] = [];
  private renewAsked = 0;
  private visits = 0;
  private nextSlot = 0;
  readonly events: { kind: 'join' | 'renew' | 'leave'; text: string }[] = [];

  constructor(input: GameState) {
    this.state = structuredClone(input);
    const s = this.state;
    const eff = effectivePlan(s);
    this.rescue = eff.rescue;
    this.ledger = new Ledger(s.day);
    const res = bookMembers(s, eff.plan, eff.coachIds, s.day);
    this.sheet = res.sheet;
    this.wanted = res.wanted;
    this.missed = res.missed;
    const used = new Set(s.usedNames);
    const r = stream(s.gameSeed, `lead-look:${s.day}`);
    this.leads = rollLeads(s, eff.plan, (_n, source) => {
      const kind = r.next() < 0.32 ? 'PT' : 'GROUP';
      const l = makeLead(r, `m${s.nextId++}`, used, kind, source);
      used.add(l.name);
      return l;
    });
    for (const l of this.leads) {
      if (bookLead(this.sheet, l)) continue;
      // 想要的課沒有開：少數人願意改上另一種
      const other: Lead = { ...l, kind: l.kind === 'PT' ? 'GROUP' : 'PT', needsRack: false };
      if (r.next() < 0.25 && bookLead(this.sheet, other)) { l.kind = other.kind; l.needsRack = false; } else this.lostLeads.push(l);
    }
  }

  get coachIds(): string[] { return this.sheet.coachIds; }
  member(id: string): Member | undefined { return this.state.members.find((m) => m.id === id); }
  lead(id: string): Lead | undefined { return this.leads.find((l) => l.id === id); }
  nameOf(id: string): string { return this.member(id)?.name ?? this.lead(id)?.name ?? '會員'; }
  taughtBy(coachId: string): number { return this.taught[coachId] ?? 0; }
  isTired(coachId: string): boolean { return this.taughtBy(coachId) >= economy.coach.tiredFrom - 1; }

  // ───────── 營業中的小事，都只加分 ─────────
  tip(memberId: string): boolean { if (this.tipped.has(memberId)) return false; this.tipped.add(memberId); return true; }
  greet(leadId: string): boolean { if (this.greeted.has(leadId)) return false; this.greeted.add(leadId); return true; }
  rest(coachId: string): boolean { if (this.rested.has(coachId)) return false; this.rested.add(coachId); return true; }

  /** 臨時調課：問約不到的會員能不能改到還有空的時段，一天問一次。 */
  askMove(memberId: string, fromSlot: number): { ok: boolean; slot?: number; reason?: 'FULL' | 'NO' } {
    const m = this.missed.find((x) => x.id === memberId);
    if (!m || this.asked.has(memberId)) return { ok: false, reason: 'NO' };
    const slots = Array.from({ length: SLOTS }, (_, i) => i).filter((i) => i >= fromSlot).sort((a, b) => Math.abs(a - m.prefSlot) - Math.abs(b - m.prefSlot));
    const yes = stream(this.state.gameSeed, `move:${this.state.day}:${memberId}`).next() < 0.35 + m.habit / 200;
    if (!yes) { this.asked.set(memberId, 'NO'); return { ok: false, reason: 'NO' }; }
    for (const sl of slots) {
      if (this.sheet.tryMember(m, sl)) {
        this.asked.set(memberId, 'YES');
        this.missed.splice(this.missed.indexOf(m), 1);
        return { ok: true, slot: sl };
      }
    }
    return { ok: false, reason: 'FULL' };
  }

  // ───────── 上完一格 ─────────
  completeSlot(slot: number): Booking[] {
    if (slot !== this.nextSlot) throw new Error(`時段要照順序結束：${slot}`);
    this.nextSlot++;
    const done = this.sheet.bookings.filter((b) => b.slot === slot);
    for (const b of done) this.completeBooking(b);
    return done;
  }

  private completeBooking(b: Booking): void {
    const s = this.state;
    const def = coachDef(b.coachId);
    const nth = (this.taught[b.coachId] = (this.taught[b.coachId] ?? 0) + 1);
    const tired = nth >= Math.min(economy.coach.tiredFrom, def.maxLessons) ? (this.rested.has(b.coachId) ? 0.7 : 1.5) : 0;
    const heads = b.memberIds.length + b.leadIds.length;
    const crowd = heads >= 6 ? 0.5 : 0;
    b.status = 'DONE';
    this.visits += b.memberIds.length + b.leadIds.length;
    let value = 0;
    for (const id of b.memberIds) {
      const m = this.member(id);
      if (!m) continue;
      if (m.payMode === 'CARD') {
        this.ledger.record(`lesson:${b.id}:${id}`, 'LESSON_CARD', m.creditValue);
        value += m.creditValue;
        m.credits--;
      } else {
        const p = s.plan.prices[m.kind];
        this.ledger.record(`lesson:${b.id}:${id}`, 'LESSON_SINGLE', p);
        s.cash += p;
        value += p;
      }
      m.lessons++;
      m.missStreak = 0;
      s.totals.lessons++;
      const gain = m.kind === 'PT' ? PT_GAIN + def.ptBonus : groupGain(heads) + def.groupBonus - crowd;
      m.habit = clamp(m.habit + gain - tired + (this.tipped.has(id) ? 2 : 0), 0, 100);
      this.satisfaction.push(clamp(0.52 + m.habit / 320 - tired * 0.06 - crowd * 0.08 + (this.tipped.has(id) ? 0.05 : 0), 0, 1));
      if (m.payMode === 'CARD' && m.credits === 0) this.askRenew(m);
      else if (m.payMode === 'SINGLE') this.maybeStopSingle(m);
    }
    for (const id of b.leadIds) {
      const l = this.lead(id);
      if (!l) continue;
      const fee = economy.price[l.kind].trial;
      this.ledger.record(`trial:${id}`, 'TRIAL', fee);
      s.cash += fee;
      value += fee;
      this.satisfaction.push(clamp(0.7 - tired * 0.06 + (this.greeted.has(id) ? 0.06 : 0), 0, 1));
      this.askJoin(l);
    }
    this.coachValue[b.coachId] = (this.coachValue[b.coachId] ?? 0) + value;
  }

  /** 跟一般行情（usual）比，貴了多少。看的是想買的那張卡每堂多少。 */
  private priceMood(kind: Member['kind'], perLesson: Money): number { return perLesson / economy.price[kind].usual - 1; }
  /** 想買哪一種卡。單獨抽籤，不影響其他人的運氣。 */
  private wantCard(id: string, lessons: number, kind: Member['kind'], habit: number): CardOffer {
    return pickOffer(stream(this.state.gameSeed, `card:${id}:${lessons}`), this.state.plan.prices, kind, habit);
  }

  private askJoin(l: Lead): void {
    const s = this.state;
    const r = stream(s.gameSeed, `join:${l.id}`);
    const base = l.kind === 'PT' ? 0.4 : 0.5;
    const want = this.wantCard(l.id, 0, l.kind, 50);
    const p = base * Math.exp(-1.5 * this.priceMood(l.kind, want.price)) + (s.reputation - 3) * 0.04 + (this.greeted.has(l.id) ? 0.1 : 0) + (l.source === 'REFERRAL' ? 0.12 : 0);
    if (r.next() >= clamp(p, 0.03, 0.9)) return;
    const card = r.next() < 0.4 + 3 * cardSaving(s.plan.prices, l.kind);
    const m = memberFromLead(r, l, s.day, card ? want : null);
    // 今天上過課了，明天起照自己的星期來
    s.members.push(m);
    s.usedNames.push(m.name);
    s.totals.joined++;
    if (card) this.sellCard(m, want, `join:${m.id}`);
    this.joined.push({ name: m.name, kind: m.kind, source: m.source, card, ...(card ? { size: want.lessons } : {}) });
    this.events.push({ kind: 'join', text: `${m.name}加入了${card ? `，買了 ${want.lessons} 堂卡` : '，先單堂付費'}` });
  }

  private sellCard(m: Member, o: CardOffer, eventId: string): void {
    const s = this.state;
    m.payMode = 'CARD';
    m.credits = m.cardSize = o.lessons;
    m.creditValue = o.price;
    this.ledger.record(`card:${eventId}`, 'CARD_SALE', offerTotal(o));
    s.cash += offerTotal(o);
  }

  private askRenew(m: Member): void {
    const s = this.state;
    const r = stream(s.gameSeed, `renew:${m.id}:${m.lessons}`);
    this.renewAsked++;
    let want = this.wantCard(m.id, m.lessons, m.kind, m.habit);
    const p = clamp(0.2 + m.habit / 110 - 0.35 * this.priceMood(m.kind, want.price), 0.05, 0.92);
    if (r.next() >= p) return this.leave(m, 'NO_RENEW');
    // 練出心得的團課會員，有些會改上一對一
    if (m.kind === 'GROUP' && m.habit >= 80 && r.next() < 0.12) { m.kind = 'PT'; m.needsRack = r.next() < 0.6; want = this.wantCard(m.id, m.lessons, 'PT', m.habit); }
    this.sellCard(m, want, `renew:${m.id}:${m.lessons}`);
    this.renewed.push(m.name);
    this.renewedSize.push(want.lessons);
    this.events.push({ kind: 'renew', text: `${m.name}續了一張 ${want.lessons} 堂卡` });
  }

  private maybeStopSingle(m: Member): void {
    const r = stream(this.state.gameSeed, `single:${m.id}:${m.lessons}`);
    if (r.next() < clamp(0.14 - m.habit * 0.0011, 0.02, 0.2)) this.leave(m, 'SINGLE');
    else if (m.lessons >= 4 && r.next() < 0.1 + cardSaving(this.state.plan.prices, m.kind)) this.sellCard(m, this.wantCard(m.id, m.lessons, m.kind, m.habit), `upgrade:${m.id}:${m.lessons}`);
  }

  private leave(m: Member, reason: LeaveReason): void {
    const s = this.state;
    const gross = m.credits * m.creditValue;
    const fee = Math.min(Math.round(gross * economy.refundFeeRate), economy.refundFeeMax);
    if (gross > 0) {
      this.ledger.record(`refund:${m.id}`, 'REFUND', gross - fee);
      this.ledger.record(`refund-fee:${m.id}`, 'REFUND_FEE', fee);
      s.cash -= gross - fee;
    }
    s.members.splice(s.members.indexOf(m), 1);
    s.totals.left++;
    this.left.push({ name: m.name, reason, refund: gross - fee });
    this.events.push({ kind: 'leave', text: `${m.name}不來了` });
  }

  // ───────── 收店 ─────────
  close(): { state: GameState; report: DayReport } {
    if (this.nextSlot !== SLOTS) throw new Error('還有課沒上完');
    if (this.report) return { state: this.state, report: this.report };
    const s = this.state;
    const missed = this.missed.map((m) => ({ id: m.id, name: m.name, slot: m.prefSlot, kind: m.kind }));
    const rackShort = this.missed.filter((m) => this.sheet.blockedByRack(m)).length;
    for (const ref of this.missed) {
      const m = this.member(ref.id);
      if (!m) continue;
      m.missStreak++;
      m.habit = clamp(m.habit - 6, 0, 100);
      this.satisfaction.push(0.15);
    }
    this.lostLeads.forEach(() => this.satisfaction.push(0.1));
    for (const m of [...s.members]) {
      m.habit = clamp(m.habit - 0.4, 0, 100);
      if (m.missStreak >= 3) this.leave(m, 'NO_SLOT');
      else if (m.habit <= 15) this.leave(m, 'HABIT');
    }
    // 薪水
    const coachPay: DayReport['coachPay'] = [];
    for (const id of this.coachIds) {
      const value = this.coachValue[id] ?? 0;
      let pay = 0;
      const hired = s.coaches.find((c) => c.id === id);
      if (hired) {
        pay = hired.pay === 'COMMISSION' ? Math.round(value * economy.coach.commissionRate) : BASE_PER_DAY + Math.round(value * economy.coach.baseRate);
        this.ledger.record(`wage:${id}`, 'WAGE', pay);
        s.cash -= pay;
      }
      coachPay.push({ id, name: coachDef(id).name, lessons: this.taughtBy(id), value, pay });
    }
    // 固定費；保底日從當天收到的現金付，付不出的部分免收
    const got = this.ledger.entries.filter((e) => e.cashDelta > 0).reduce((a, e) => a + e.cashDelta, 0);
    const fixed = this.rescue ? Math.min(economy.rescueFixed, got) : FIXED_PER_DAY;
    this.ledger.record('fixed', 'FIXED', fixed);
    s.cash -= fixed;
    const ad = !this.rescue && s.plan.ad ? economy.adPerDay : 0;
    if (ad) { this.ledger.record('ad', 'AD', ad); s.cash -= ad; }

    const star = scoreFromSatisfaction(this.satisfaction);
    s.reputation = clamp(nextReputation(s.reputation, star), 1, 5);
    const bySource: Record<string, number> = {};
    for (const l of this.leads) bySource[l.source] = (bySource[l.source] ?? 0) + 1;
    const profit = this.ledger.incomeDelta();
    s.totals.profit += profit;
    const report: DayReport = {
      day: s.day,
      revenue: this.ledger.sum('LESSON_CARD', 'LESSON_SINGLE', 'TRIAL', 'REFUND_FEE'),
      wage: this.ledger.sum('WAGE'), fixed, ad, profit,
      cardSales: this.ledger.sum('CARD_SALE'), refunds: this.ledger.sum('REFUND'),
      cashEnd: s.cash, deferredEnd: deferredOf(s.members), owedLessons: owedLessons(s.members), usable: usableCash(s),
      lessons: this.sheet.bookings.length, visits: this.visits,
      booked: this.wanted.filter((m) => !missed.some((x) => x.id === m.id)).map((m) => m.name), missed,
      joined: this.joined, left: this.left, renewed: this.renewed, renewedSize: this.renewedSize, renewAsked: this.renewAsked,
      leads: this.leads.length, leadsLost: this.lostLeads.length, leadsBySource: bySource,
      coachPay, tips: this.tipped.size + this.greeted.size + this.rested.size + [...this.asked.values()].filter((v) => v === 'YES').length,
      star, reputation: s.reputation, members: s.members.length, rescue: this.rescue,
      rackShort,
    };
    this.report = report;
    s.reports = [...s.reports, report].slice(-120);
    s.day++;
    if (needsRescue(s)) s.plan.ad = false;
    return { state: s, report };
  }
}

/** 不演現場，直接跑完一天。測試和平衡試算用，規則和現場完全相同。 */
export function runDay(s: GameState, act?: (e: DayEngine) => void): { state: GameState; report: DayReport; engine: DayEngine } {
  const e = new DayEngine(s);
  act?.(e);
  for (let i = 0; i < SLOTS; i++) e.completeSlot(i);
  return { ...e.close(), engine: e };
}
