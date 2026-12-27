import { coachDef, economy, goalDef, hourText, WEEKDAY, weekdayOf } from './content';
import { owedLessons } from './members';
import { comesOn } from './schedule';
import type { DayReport, GameState, LeaveReason, Member } from './types';

export const money = (n: number): string => `${n < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
export const REASON: Record<LeaveReason, string> = { NO_SLOT: '連續三次約不到課', HABIT: '習慣斷了', NO_RENEW: '卡用完沒續', SINGLE: '單堂上完就沒再來' };
export const KIND_NAME = { PT: '一對一', GROUP: '團課', TRIAL: '體驗', REST: '休息' } as const;
export const dayName = (day: number): string => `第 ${day} 天・${WEEKDAY[weekdayOf(day)]}`;

export type Risk = 'MISS' | 'LOW' | 'LAST' | 'OK';
export function riskOf(m: Member): Risk {
  if (m.missStreak >= 2) return 'MISS';
  if (m.habit < 35) return 'LOW';
  if (m.payMode === 'CARD' && m.credits <= 1) return 'LAST';
  return 'OK';
}
export const riskText = (m: Member): string => {
  switch (riskOf(m)) {
    case 'MISS': return `已經 ${m.missStreak} 次約不到，再一次就會退費`;
    case 'LOW': return '習慣快斷了';
    case 'LAST': return m.habit >= 55 ? '卡快用完，應該會續' : '卡快用完，不一定會續';
    default: return m.missStreak === 1 ? '上次沒約到' : '';
  }
};

/** 打烊時最多講三件事，最重要的先講，附一個看得懂的建議。 */
export function insights(s: GameState, r: DayReport): { title: string; body: string }[] {
  const out: { w: number; title: string; body: string }[] = [];
  if (r.rescue) out.push({ w: 100, title: '今天是保底營業', body: '現金不夠付固定費，所以只開晚上四格。先把欠的課上完、少花錢，收到新的堂數卡就會恢復。' });
  if (r.missed.length) {
    const by: Record<string, number> = {};
    for (const m of r.missed) { const k = `${hourText(m.slot)} 的${KIND_NAME[m.kind]}`; by[k] = (by[k] ?? 0) + 1; }
    const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0]!;
    const names = r.missed.slice(0, 3).map((m) => m.name).join('、');
    out.push({ w: 60 + r.missed.length * 5, title: `${r.missed.length} 位想來但約不到`, body: `${names}${r.missed.length > 3 ? '等人' : ''}沒排到課，最缺的是 ${top[0]}。可以在課表多開一格${s.coaches.length < economy.coach.maxHired ? '，或請一位教練' : ''}。` });
  }
  const danger = s.members.filter((m) => riskOf(m) === 'MISS');
  if (danger.length) out.push({ w: 80, title: `${danger.map((m) => m.name).slice(0, 3).join('、')}快要退費了`, body: `習慣的時段是 ${[...new Set(danger.map((m) => hourText(m.prefSlot)))].slice(0, 3).join('、')}。下次來之前，先把那格留給${KIND_NAME[danger[0]!.kind]}。` });
  const gone = r.left.filter((l) => l.reason === 'NO_SLOT' || l.reason === 'HABIT');
  if (gone.length) out.push({ w: 90, title: `${gone.map((l) => l.name).join('、')}離開了`, body: `${REASON[gone[0]!.reason]}，退了 ${money(gone.reduce((a, l) => a + l.refund, 0))}。` });
  if (r.leadsLost >= 2) out.push({ w: 45, title: `${r.leadsLost} 位新客約不到體驗`, body: '想體驗的人也喜歡晚上。在課表留一格「體驗」，或多開一班團課，才接得住。' });
  const nightPt = r.coachPay.filter((c) => c.lessons >= coachDef(c.id).maxLessons);
  if (nightPt.length) out.push({ w: 40, title: `${nightPt.map((c) => c.name).join('、')}今天教滿了`, body: `一天最多 ${coachDef(nightPt[0]!.id).maxLessons} 堂，第 6 堂起會累，課的效果比較差。${s.coaches.length ? '' : '人手不夠時，再多廣告也接不住。'}` });
  const last = s.members.filter((m) => riskOf(m) === 'LAST');
  if (last.length) out.push({ w: 25, title: `${last.length} 位的卡快用完`, body: `${last.slice(0, 3).map((m) => m.name).join('、')}最近要決定續不續。習慣越高越會續，先別讓他們約不到。`.replace('他們', '這幾位') });
  if (r.rackShort) out.push({ w: 58 + r.rackShort * 6, title: `${r.rackShort} 位卡在深蹲架被占`, body: '兩座架子同時都有人用。把其中一堂移到早一點的時段，就排得下。' });
  const idle = r.coachPay.find((c) => c.lessons <= 1 && s.coaches.some((h) => h.id === c.id));
  if (idle) out.push({ w: 38, title: `${idle.name}今天只教了 ${idle.lessons} 堂`, body: s.coaches.find((h) => h.id === idle.id)!.pay === 'BASE' ? '底薪照付。會員還不多時，抽成制比較省。' : '抽成制沒課就不用付，慢慢把會員養起來就好。' });
  if (!out.length) out.push({ w: 1, title: '今天很順', body: r.renewed.length ? `${r.renewed.slice(0, 3).join('、')}續了卡。` : '想來的會員都約到了。' });
  return out.sort((a, b) => b.w - a.w).slice(0, 3).map(({ title, body }) => ({ title, body }));
}

/** 開店投入多少、開店到現在總共賺多少、離回本還差多少。 */
export interface Payback { invested: number; earned: number; left: number; /** 照最近 7 天的平均，大約還要幾天；沒賺錢就是 null。 */ days: number | null }
export function payback(s: GameState): Payback {
  const invested = s.setup.reduce((a, x) => a + x.count * x.unit, 0);
  const left = Math.max(0, invested - s.totals.profit);
  const last = s.reports.slice(-7);
  const avg = last.length ? last.reduce((a, r) => a + r.profit, 0) / last.length : 0;
  return { invested, earned: s.totals.profit, left, days: left && avg > 0 ? Math.ceil(left / avg) : null };
}

export interface MonthSummary { avgProfit: number; totalProfit: number; founders: number; stayed: number; owed: number; members: number; joined: number; left: number; reputation: number; best: DayReport; grade: string; comment: string }
export function monthSummary(s: GameState): MonthSummary {
  const rs = s.reports.filter((r) => r.day <= economy.days);
  const total = rs.reduce((a, r) => a + r.profit, 0);
  const avg = Math.round(total / Math.max(1, rs.length));
  const stayed = s.founders.filter((f) => s.members.some((m) => m.id === f)).length;
  const keep = stayed / s.founders.length;
  const score = (avg >= 4000 ? 2 : avg >= 2000 ? 1 : 0) + (keep >= 0.75 ? 2 : keep >= 0.5 ? 1 : 0) + (s.reputation >= 3.8 ? 1 : 0);
  const grade = ['還在暖身', '站穩了', '有口碑', '巷子裡的人氣店', '樓上天天有課', '樓上天天有課'][score]!;
  const comment = keep < 0.5 ? '老會員走了不少，下個月先想想晚上的課夠不夠。' : avg < 2000 ? '人留住了，再來要讓空的時段變少。' : '人留住了，也賺到錢了。';
  return { avgProfit: avg, totalProfit: total, founders: s.founders.length, stayed, owed: owedLessons(s.members), members: s.members.length, joined: s.totals.joined, left: s.totals.left, reputation: s.reputation, best: rs.reduce((a, r) => (r.profit > a.profit ? r : a), rs[0]!), grade, comment };
}

export const nextVisit = (m: Member, day: number): string => { for (let i = 0; i < 7; i++) if (comesOn(m, day + i)) return i === 0 ? '今天' : i === 1 ? '明天' : WEEKDAY[weekdayOf(day + i)]!; return ''; };
export const memberLine = (m: Member): string => `${goalDef(m.goal).name}・常來 ${hourText(m.prefSlot)}`;

