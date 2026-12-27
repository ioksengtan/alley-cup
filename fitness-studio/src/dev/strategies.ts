import { newGameState } from '../core/session';
import { suggestSchedule } from '../domain/booking';
import { runDay, type DayEngine } from '../domain/day_engine';
import { activeCoachIds } from '../domain/schedule';
import type { GameState, PayMode } from '../domain/types';

/** 固定打法：每天照同一套原則排課，不做現場小事。測試和平衡試算用。 */
export interface Strategy { name: string; style: 'mix' | 'pt' | 'group'; coach?: string; pay?: PayMode; ad?: boolean; keepDefault?: boolean; hireDay?: number; coach2?: string; pay2?: PayMode; hire2Day?: number; act?: (e: DayEngine) => void }
export const STRATEGIES: Strategy[] = [
  { name: '一人・只一對一', style: 'pt' },
  { name: '一人・只團課', style: 'group' },
  { name: '一人・兩種都開', style: 'mix' },
  { name: '一人・兩種都開＋廣告', style: 'mix', ad: true },
  { name: '二人抽成・兩種都開', style: 'mix', coach: 'AGANG', pay: 'COMMISSION' },
  { name: '二人底薪・兩種都開', style: 'mix', coach: 'AGANG', pay: 'BASE' },
  { name: '什麼都不改（預設課表）', style: 'mix', keepDefault: true },
  { name: '二人抽成・只一對一', style: 'pt', coach: 'AGANG', pay: 'COMMISSION' },
  { name: '二人抽成・只團課', style: 'group', coach: 'MIMI', pay: 'COMMISSION' },
  { name: '二人抽成・兩種都開＋廣告', style: 'mix', coach: 'AGANG', pay: 'COMMISSION', ad: true },
  { name: '二人底薪・兩種都開＋廣告', style: 'mix', coach: 'AGANG', pay: 'BASE', ad: true },
  { name: '第 10 天才請抽成教練・兩種都開', style: 'mix', coach: 'AGANG', pay: 'COMMISSION', hireDay: 10 },
  { name: '一人・兩種都開＋現場小事全做', style: 'mix', act: (e) => { for (const b of e.sheet.bookings) { b.memberIds.forEach((id, i) => { if (i % 3 === 0) e.tip(id); }); b.leadIds.forEach((id) => e.greet(id)); } for (const m of [...e.missed]) e.askMove(m.id, 0); e.rest('OWNER'); } },
  { name: '三人抽成＋廣告', style: 'mix', coach: 'AGANG', coach2: 'MIMI', ad: true },
  { name: '三人底薪＋廣告', style: 'mix', coach: 'AGANG', pay: 'BASE', coach2: 'XIAOTIAN', ad: true },
  { name: '三人抽成・只一對一', style: 'pt', coach: 'AGANG', coach2: 'XIAOTIAN' },
];

export function playDays(seed: string, st: Strategy, days: number, each?: (s: GameState) => void): GameState {
  let s = newGameState(seed);
  const hire = (id: string, pay: PayMode = 'COMMISSION'): void => { s.coaches = [...s.coaches, { id, pay, sinceDay: s.day, payChangedDay: s.day }]; };
  const setup = (): void => {
    if (st.coach && s.day === (st.hireDay ?? 1)) hire(st.coach, st.pay);
    if (st.coach2 && s.day === (st.hire2Day ?? 1)) hire(st.coach2, st.pay2 ?? st.pay);
  };
  setup();
  for (let d = 0; d < days; d++) {
    s.plan.ad = !!st.ad;
    if (!st.keepDefault) s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day, st.style);
    s = runDay(s, st.act).state;
    setup();
    each?.(s);
  }
  return s;
}
