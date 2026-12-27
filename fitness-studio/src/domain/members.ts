import { stream, type Rng } from '../core/rng';
import { economy, goalDef, memberContent, SLOTS } from './content';
import type { CourseKind, GameState, Lead, Member, Money, Prices, Source } from './types';


/** 現在買得到的卡：一對一有 10、20、30 堂三種，團課只有 10 堂。 */
export interface CardOffer { lessons: number; /** 每堂多少。 */ price: Money }
export const cardOffers = (p: Prices, kind: CourseKind): CardOffer[] => kind === 'PT'
  ? economy.ptCards.map((c, i) => ({ lessons: c.lessons, price: p.ptCards[i]! }))
  : [{ lessons: economy.cardLessons, price: Math.round((p.GROUP * (1 - p.discount)) / 10) * 10 }];
/** 最小那張卡（10 堂）的每堂價。 */
export const cardLessonPrice = (p: Prices, kind: CourseKind): Money => cardOffers(p, kind)[0]!.price;
export const offerTotal = (o: CardOffer): Money => o.lessons * o.price;
/** 10 堂卡比單堂便宜幾成，越便宜越多人願意買卡。 */
export const cardSaving = (p: Prices, kind: CourseKind): number => (kind === 'GROUP' ? p.discount : Math.max(0, 1 - cardLessonPrice(p, 'PT') / p.PT));

/**
 * 挑哪一種卡的機會：剛加入的人多半先買 10 堂，習慣越高越敢買大張的；
 * 大張比 10 堂便宜越多越多人買（跟開局的價差比）。
 */
export function offerWeights(offers: readonly CardOffer[], habit: number): number[] {
  const c = economy.cardChoice, list = economy.ptCards;
  const t = Math.max(0, Math.min(1, (habit - c.habitFrom) / (c.habitTo - c.habitFrom)));
  return offers.map((o, i) => {
    const base = c.low[i]! + (c.high[i]! - c.low[i]!) * t;
    if (i === 0) return base;
    const save = 1 - o.price / offers[0]!.price, usual = 1 - list[i]!.price / list[0]!.price;
    return base * Math.max(0, Math.min(c.maxPull, c.noSaving + (1 - c.noSaving) * (save / usual)));
  });
}
export function pickOffer(r: Rng, p: Prices, kind: CourseKind, habit: number): CardOffer {
  const offers = cardOffers(p, kind);
  if (offers.length === 1) return offers[0]!;
  const w = offerWeights(offers, habit);
  let x = r.next() * w.reduce((a, b) => a + b, 0);
  return offers.find((_, i) => (x -= w[i]!) < 0) ?? offers[0]!;
}
/** 調一對一的價錢：堂數多的每堂不會比堂數少的貴，擋到的那一格跟著動。i 是 0 單堂、1 到 3 是三種卡。 */
export function stepPtPrice(p: Prices, i: number, d: number): Prices {
  const r = economy.price.PT;
  const row = [p.PT, ...p.ptCards];
  const v = (row[i] = Math.max(r.min, Math.min(r.max, row[i]! + d * r.step)));
  const next = row.map((x, k) => (k < i ? Math.max(x, v) : k > i ? Math.min(x, v) : x));
  return { ...p, PT: next[0]!, ptCards: next.slice(1) };
}
export const owedLessons = (ms: readonly Member[]): number => ms.reduce((s, m) => s + m.credits, 0);
export const deferredOf = (ms: readonly Member[]): Money => ms.reduce((s, m) => s + m.credits * m.creditValue, 0);
export const lockedOf = (ms: readonly Member[]): Money => Math.ceil(deferredOf(ms) * economy.escrowRate);
/** 真正能動用的現金：帳上現金扣掉替會員保管的那一半。 */
export const usableCash = (s: Pick<GameState, 'cash' | 'members'>): Money => s.cash - lockedOf(s.members);

export function stageOf(m: Pick<Member, 'goal' | 'lessons'>): string {
  const g = goalDef(m.goal);
  let i = 0;
  memberContent.stageLessons.forEach((n, k) => { if (m.lessons >= n) i = k; });
  return g.stages[Math.min(i, g.stages.length - 1)]!;
}

function pickName(r: Rng, used: Set<string>): string {
  const free = memberContent.names.filter((n) => !used.has(n));
  const pool = free.length ? free : memberContent.names;
  return pool[r.int(0, pool.length - 1)]!;
}
function pickSlot(r: Rng, kind: CourseKind): number {
  const hour = Number(r.pickWeighted(memberContent.slotWeights[kind]));
  return Math.max(0, Math.min(SLOTS - 1, hour - economy.openHour));
}
function pickWeekdays(r: Rng): number[] {
  const n = r.next() < 0.67 ? 2 : 3;
  const first = r.int(0, 6);
  // 兩次課隔開幾天，不會連兩天
  const gaps = n === 2 ? [0, 3] : [0, 2, 4];
  return gaps.map((g) => (first + g) % 7).sort((a, b) => a - b);
}

export function makeLead(r: Rng, id: string, used: Set<string>, kind: CourseKind, source: Source): Lead {
  const goal = memberContent.goals[r.int(0, memberContent.goals.length - 1)]!;
  return { id, name: pickName(r, used), kind, goal: goal.id, prefSlot: pickSlot(r, kind), needsRack: kind === 'PT' && r.next() < goal.rack, source, look: r.int(0, 999) };
}

export function memberFromLead(r: Rng, l: Lead, day: number, card: CardOffer | null): Member {
  return {
    id: l.id, name: l.name, kind: l.kind, goal: l.goal, prefSlot: l.prefSlot, needsRack: l.needsRack, look: l.look, source: l.source,
    weekdays: pickWeekdays(r), habit: 50, credits: card?.lessons ?? 0, creditValue: card?.price ?? 0, ...(card ? { cardSize: card.lessons } : {}),
    payMode: card ? 'CARD' : 'SINGLE', missStreak: 0, lessons: 1, joinedDay: day,
  };
}

/** 開局：接手前任留下的會員，每人的卡都用掉一部分。 */
export function startingMembers(seed: string, prices: Prices): { members: Member[]; names: string[]; nextId: number } {
  const r = stream(seed, 'founders');
  const used = new Set<string>();
  const members: Member[] = [];
  let n = 0;
  for (const kind of ['PT', 'GROUP'] as const) {
    for (let i = 0; i < memberContent.start[kind]; i++) {
      const lead = makeLead(r, `m${++n}`, used, kind, 'WALK_IN');
      used.add(lead.name);
      const m = memberFromLead(r, lead, 0, cardOffers(prices, kind)[0]!);
      m.credits = r.int(2, 9);
      m.lessons = economy.cardLessons - m.credits;
      m.habit = r.int(42, 62);
      // 老會員一週來三天，平均分散在每一天，開店第一天就有人上課
      m.weekdays = [0, 2, 4].map((g) => (n + g) % 7).sort((a, b) => a - b);
      members.push(m);
    }
  }
  return { members, names: [...used], nextId: n + 1 };
}
