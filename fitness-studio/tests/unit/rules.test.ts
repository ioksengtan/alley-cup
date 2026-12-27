import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GameSession, newGameState } from '../../src/core/session';
import { STRATEGIES, playDays } from '../../src/dev/strategies';
import { bookMembers, suggestSchedule } from '../../src/domain/booking';
import { BASE_PER_DAY, economy, FIXED_PER_DAY, SLOTS } from '../../src/domain/content';
import { DayEngine, groupGain, runDay } from '../../src/domain/day_engine';
import { Ledger } from '../../src/domain/ledger';
import { cardOffers, cardSaving, deferredOf, lockedOf, offerTotal, offerWeights, owedLessons, stepPtPrice, usableCash } from '../../src/domain/members';
import { insights, monthSummary, payback } from '../../src/domain/report';
import { activeCoachIds, checkPlan, cycleSlot, openSlots } from '../../src/domain/schedule';
import type { GameState } from '../../src/domain/types';
import { exportSave, importSave, readSave, SAVE_KEY, type SaveEnvelope } from '../../src/persistence/game_save';
import { MemoryStore } from '../../src/persistence/save_store';

describe('錢', () => {
  it('行情換算：固定費 3,077、底薪一天 1,188、一對一 10、20、30 堂卡照價目表', () => {
    expect(FIXED_PER_DAY).toBe(3077);
    expect(BASE_PER_DAY).toBe(1188);
    const p = newGameState('a').plan.prices;
    expect(cardOffers(p, 'PT').map((o) => [o.lessons, o.price, offerTotal(o)])).toEqual([[10, 1550, 15500], [20, 1450, 29000], [30, 1350, 40500]]);
    expect(cardOffers(p, 'GROUP').map((o) => [o.lessons, o.price, offerTotal(o)])).toEqual([[10, 990, 9900]]);
    expect(p.PT).toBe(1700);
  });
  it('同一事件只記一次', () => {
    const l = new Ledger(1);
    expect(l.record('x', 'CARD_SALE', 100)).toBe(true);
    expect(l.record('x', 'CARD_SALE', 100)).toBe(false);
    expect([l.cashDelta(), l.deferredDelta(), l.incomeDelta()]).toEqual([100, 100, 0]);
  });
  it('所有打法、每一天：現金、欠課、利潤都跟帳本對得起來', () => {
    for (const st of STRATEGIES) for (let k = 0; k < 4; k++) {
      let s: GameState = playDays(`ledger-${k}`, st, 0);
      for (let d = 0; d < 56; d++) {
        s.plan.ad = !!st.ad;
        s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day, st.style);
        const before = { cash: s.cash, def: deferredOf(s.members) };
        const { state, report, engine } = runDay(s);
        expect(state.cash - before.cash).toBe(engine.ledger.cashDelta());
        expect(deferredOf(state.members) - before.def).toBe(engine.ledger.deferredDelta());
        expect(report.profit).toBe(engine.ledger.incomeDelta());
        expect(report.profit).toBe(report.revenue - report.wage - report.fixed - report.ad);
        expect(report.owedLessons).toBe(owedLessons(state.members));
        expect(report.deferredEnd).toBe(state.members.reduce((a, m) => a + m.credits * m.creditValue, 0));
        expect(report.usable).toBe(state.cash - Math.ceil(report.deferredEnd / 2));
        for (const m of state.members) { expect(m.credits).toBeGreaterThanOrEqual(0); expect(m.habit).toBeGreaterThanOrEqual(0); expect(m.habit).toBeLessThanOrEqual(100); }
        expect(new Set(state.members.map((m) => m.id)).size).toBe(state.members.length);
        s = state;
      }
    }
  }, 60000);
  it('退費：照剩餘堂數，手續費 20%，最多 9,000', () => {
    const s = newGameState('refund');
    s.members = s.members.slice(0, 1);
    Object.assign(s.members[0]!, { kind: 'PT', credits: 10, creditValue: 1350, missStreak: 2, weekdays: [0], prefSlot: 0, habit: 60 });
    s.plan.schedule.OWNER = Array.from({ length: SLOTS }, () => 'REST');
    s.plan.acceptNew = false;
    const r = runDay(s).report;
    expect(r.left).toEqual([{ name: s.members[0]!.name, reason: 'NO_SLOT', refund: 13500 - 2700 }]);
    expect(r.deferredEnd).toBe(0);
    Object.assign(s.members[0]!, { creditValue: 6000 });
    expect(runDay(s).report.left[0]!.refund).toBe(60000 - 9000);
  });
  it('抽成和底薪一天約 3.5 堂一對一打平', () => {
    expect(BASE_PER_DAY / (economy.coach.commissionRate - economy.coach.baseRate) / 1350).toBeCloseTo(3.52, 1);
  });
  it('保底：現金付不出固定費時只開晚上，固定費從當天收入付，不會越虧越多', () => {
    let s = newGameState('rescue');
    s.cash = 300;
    s.coaches = [{ id: 'AGANG', pay: 'BASE', sinceDay: 1, payChangedDay: 1 }];
    s.plan.schedule.AGANG = [...s.plan.schedule.OWNER!].map((k) => (k === 'GROUP' ? 'PT' : k));
    s.plan.ad = true;
    const { report, engine } = runDay(s);
    expect(report.rescue).toBe(true);
    expect(report.wage + report.ad).toBe(0);
    expect(report.fixed).toBeLessThanOrEqual(economy.rescueFixed);
    expect(engine.sheet.bookings.every((b) => b.slot >= SLOTS - 4 && b.coachId === 'OWNER')).toBe(true);
    // 一直擺著也救得回來
    let recovered = 0;
    for (let k = 0; k < 20; k++) { s = newGameState(`rescue-${k}`); s.cash = 0; for (let d = 0; d < 28; d++) s = runDay(s).state; if (s.cash >= FIXED_PER_DAY) recovered++; }
    expect(recovered).toBeGreaterThanOrEqual(18);
  });
});

describe('排課和約課', () => {
  it('課表限制：一天最多 8 格，同一時段只能一班團課；點格子換課不會做出違規的課表', () => {
    const s = newGameState('plan');
    s.coaches = [{ id: 'MIMI', pay: 'COMMISSION', sinceDay: 1, payChangedDay: 1 }];
    s.plan.schedule.MIMI = Array.from({ length: SLOTS }, () => 'REST');
    for (let n = 0; n < 200; n++) {
      s.plan = cycleSlot(s, n % 3 ? 'OWNER' : 'MIMI', (n * 7) % SLOTS);
      expect(checkPlan(s)).toBeNull();
      expect(openSlots(s.plan.schedule.OWNER!)).toBeLessThanOrEqual(economy.coach.maxOpenSlots);
    }
  });
  it('約課：不會超過教練、場地、團課人數的上限，時間差不超過一小時', () => {
    for (const st of STRATEGIES) for (let k = 0; k < 5; k++) {
      const s = playDays(`book-${k}`, st, 30);
      const e = new DayEngine(s);
      for (const b of e.sheet.bookings) {
        expect(b.memberIds.length + b.leadIds.length).toBeLessThanOrEqual(b.kind === 'GROUP' ? economy.groupMax : 1);
        for (const id of b.memberIds) expect(Math.abs(e.member(id)!.prefSlot - b.slot)).toBeLessThanOrEqual(1);
        for (const id of b.memberIds) if (e.member(id)!.kind === 'PT' && e.member(id)!.needsRack) expect(b.space).toBe('RACK');
      }
      for (let i = 0; i < SLOTS; i++) for (const sp of ['RACK', 'FLOOR']) expect(e.sheet.bookings.filter((b) => b.slot === i && b.space === sp).length).toBeLessThanOrEqual(sp === 'RACK' ? s.racks : 1);
      for (const id of e.coachIds) expect(e.sheet.load(id)).toBeLessThanOrEqual(7);
      expect(new Set(e.sheet.bookings.flatMap((b) => b.memberIds)).size + e.missed.length).toBe(e.wanted.length);
    }
  });
  it('開店前看到的「誰約得到」跟真的營業一樣', () => {
    for (let k = 0; k < 10; k++) {
      const s = playDays(`preview-${k}`, STRATEGIES[2]!, k * 3);
      const p = bookMembers(s, s.plan, ['OWNER'], s.day);
      expect(new DayEngine(s).missed.map((m) => m.id)).toEqual(p.missed.map((m) => m.id));
    }
  });
  it('同一份存檔重跑，結果完全相同', () => {
    const a = playDays('det', STRATEGIES[9]!, 40), b = playDays('det', STRATEGIES[9]!, 40);
    expect(a).toEqual(b);
  });
  it('第一天就有人上課', () => {
    for (let k = 0; k < 20; k++) expect(new DayEngine(newGameState(`d1-${k}`)).wanted.length).toBeGreaterThanOrEqual(6);
  });
  it('調課一天只問一次，成功就排進課表', () => {
    let ok = 0, asked = 0;
    for (let k = 0; k < 30; k++) {
      const e = new DayEngine(playDays(`move-${k}`, STRATEGIES[6]!, 12));
      for (const m of [...e.missed]) { asked++; const r = e.askMove(m.id, 0); if (r.ok) { ok++; expect(e.sheet.bookings.some((b) => b.slot === r.slot && b.memberIds.includes(m.id))).toBe(true); } if (e.asked.get(m.id)) expect(e.askMove(m.id, 0).ok).toBe(false); }
    }
    expect(asked).toBeGreaterThan(5);
    expect(ok).toBeGreaterThan(0);
  });
});

describe('流程和存檔', () => {
  it('舊存檔升級：會員、堂數、欠課、現金一毛不少，舊卡照原價上完，課表重排成一班兩人', () => {
    for (const [file, day, refund, group] of [['save-0.1.0.txt', 18, 0, 1100], ['save-0.3.0.txt', 36, 80000, 1250]] as const) {
      const text = readFileSync(`tests/fixtures/${file}`, 'utf8');
      const old = JSON.parse(text).state as GameState;
      const store = new MemoryStore();
      store.set(SAVE_KEY, text);
      const { session, resumed, note } = GameSession.resume(store, 'x');
      const s = session.state;
      expect(resumed).toBe(true);
      expect(note).toContain('最多 2 人');
      expect([s.day, s.racks, s.schemaVersion, s.cash]).toEqual([day, 2, 6, old.cash + refund]);
      expect(s.plan.prices).toMatchObject({ GROUP: group, discount: old.plan.prices.discount });
      expect(s.plan.prices.ptCards.length).toBe(3);
      const keep = (m: GameState['members'][number]) => ({ ...m, missStreak: 0 });
      expect(s.members.map(keep)).toEqual(old.members.map(keep));
      expect(deferredOf(s.members)).toBe(deferredOf(old.members));
      expect(checkPlan(s)).toBeNull();
      // 舊卡一堂還是 360 元，上完才會用新價錢續卡
      const cards = s.members.filter((m) => m.kind === 'GROUP' && m.payMode === 'CARD');
      expect(cards.length).toBeGreaterThan(5);
      const before = { cash: s.cash, def: deferredOf(s.members) };
      const { state, engine, report } = runDay(s);
      expect(state.cash - before.cash).toBe(engine.ledger.cashDelta());
      expect(deferredOf(state.members) - before.def).toBe(engine.ledger.deferredDelta());
      for (const b of engine.sheet.bookings) expect(b.memberIds.length + b.leadIds.length).toBeLessThanOrEqual(b.kind === 'GROUP' ? 2 : 1);
      for (const m of cards) { const n = state.members.find((x) => x.id === m.id); if (n && n.credits === m.credits - 1) expect(engine.ledger.entries.find((e) => e.eventId.startsWith('lesson:') && e.eventId.endsWith(`:${m.id}`))!.amount).toBe(m.creditValue); }
      expect(report.left.filter((l) => l.reason === 'NO_SLOT')).toEqual([]);
      // 存一次之後就是新版，不會再重排或換算一次
      session.persist('PLAN');
      const again = GameSession.resume(store, 'x');
      expect(again.note).toBeNull();
      expect(again.session.state).toEqual(session.state);
    }
  });
  it('舊存檔接著玩四週：多數團課會員約得到，走的人都有退費紀錄', () => {
    const store = new MemoryStore();
    store.set(SAVE_KEY, readFileSync('tests/fixtures/save-0.3.0.txt', 'utf8'));
    let s = GameSession.resume(store, 'x').session.state;
    const group = s.members.filter((m) => m.kind === 'GROUP').length;
    let noSlot = 0; const prof: number[] = [];
    for (let d = 0; d < 28; d++) {
      s.plan.schedule = { ...s.plan.schedule, ...suggestSchedule(s, activeCoachIds(s), s.day) };
      const r = runDay(s); s = r.state; prof.push(r.report.profit);
      noSlot += r.report.left.filter((l) => l.reason === 'NO_SLOT').length;
    }
    console.log({ group, noSlot, avg: Math.round(prof.reduce((a, b) => a + b, 0) / 28), groupLeft: s.members.filter((m) => m.kind === 'GROUP').length });
    expect(noSlot).toBeLessThanOrEqual(group / 4);
    expect(Math.min(...prof)).toBeGreaterThan(-3000);
  });
  it('團課人數是設定：改回六個人也排得出來', () => {
    const keep = economy.groupMax;
    try {
      economy.groupMax = 6;
      const s = newGameState('six');
      s.members.forEach((m) => { m.kind = 'GROUP'; m.prefSlot = 7; m.weekdays = [0, 1, 2, 3, 4, 5, 6]; m.needsRack = false; });
      s.plan.schedule = suggestSchedule(s, ['OWNER'], 1);
      expect(Math.max(...runDay(s).engine.sheet.bookings.map((b) => b.memberIds.length))).toBe(6);
      expect(groupGain(6)).toBe(3.5);
      expect(groupGain(2)).toBe(5.5);
    } finally { economy.groupMax = keep; }
  });
  it('請教練：薪水談好 7 天內不能改，保管的錢不能拿來請人', () => {
    const ses = new GameSession(new MemoryStore(), 'hire');
    expect(ses.hire('AGANG', 'COMMISSION')).toBeNull();
    expect(checkPlan(ses.state)).toBeNull();
    expect(ses.setPay('AGANG', 'BASE')).toContain('7 天');
    ses.state.day += 7;
    expect(ses.setPay('AGANG', 'BASE')).toBeNull();
    const poor = new GameSession(new MemoryStore(), 'poor');
    poor.state.cash = lockedOf(poor.state.members) + 1000;
    expect(usableCash(poor.state)).toBe(1000);
    expect(poor.hire('AGANG', 'BASE')).not.toBeNull();
  });
  it('開店投入：開局就有兩座深蹲架，全部器材記 566,100 元，不扣現金、不算進每天利潤；回本進度跟著累積利潤走', () => {
    const s = newGameState('setup');
    expect([s.racks, s.cash]).toEqual([2, 150000]);
    expect(s.setup[0]).toMatchObject({ item: 'RACK', count: 2, unit: 80000 });
    const all = s.setup.reduce((a, x) => a + x.count * x.unit, 0);
    expect(all).toBe(566100);
    expect(payback(s)).toEqual({ invested: all, earned: 0, left: all, days: null });
    const { state, report, engine } = runDay(s);
    expect(report.profit).toBe(engine.ledger.incomeDelta());
    expect(state.cash - s.cash).toBe(engine.ledger.cashDelta());
    const later = playDays('setup', STRATEGIES[13]!, 45);
    const earned = later.reports.reduce((a, r) => a + r.profit, 0);
    expect(payback(later)).toMatchObject({ invested: all, earned, left: Math.max(0, all - earned) });
    expect(payback({ ...later, totals: { ...later.totals, profit: all - 10000 } })).toMatchObject({ left: 10000 });
  });
  it('同一版存檔格式、但開店投入的明細是舊的：讀進來換成現在的明細，不跳提示', () => {
    const store = new MemoryStore();
    const ses = new GameSession(store, 'old-setup');
    ses.state.setup = ses.state.setup.slice(0, 3);
    ses.persist('PLAN');
    const { session, note } = GameSession.resume(store, 'x');
    expect(note).toBeNull();
    expect(payback(session.state).invested).toBe(566100);
    expect(session.state.cash).toBe(ses.state.cash);
  });
  it('0.4 和 0.5 的存檔：都是兩座、投入記全部器材；買過第二座的退回 80,000，其他現金不動，課表不重排', () => {
    for (const [file, refund] of [['save-0.4.0.txt', 80000], ['save-0.4.0-one.txt', 0], ['save-0.5.0.txt', 0]] as const) {
      const text = readFileSync(`tests/fixtures/${file}`, 'utf8');
      const old = JSON.parse(text).state as GameState;
      const store = new MemoryStore();
      store.set(SAVE_KEY, text);
      const { session, note } = GameSession.resume(store, 'x');
      const s = session.state;
      expect([s.racks, s.cash, s.schemaVersion]).toEqual([2, old.cash + refund, 6]);
      expect(payback(s).invested).toBe(566100);
      expect(s.members).toEqual(old.members);
      expect({ ...s.plan, prices: null }).toEqual({ ...old.plan, prices: null });
      expect([s.plan.prices.GROUP, s.plan.prices.discount]).toEqual([old.plan.prices.GROUP, old.plan.prices.discount]);
      expect(note).toContain('全部器材');
      expect(note!.includes('兩座深蹲架')).toBe(file !== 'save-0.5.0.txt');
      expect(note!.includes('退回現金')).toBe(refund > 0);
      expect(JSON.stringify(s)).not.toMatch(/purchases|"equip"/);
      session.persist('PLAN');
      const again = GameSession.resume(store, 'x');
      expect(again.note).toBeNull();
      expect(again.session.state).toEqual(s);
    }
  });
  it('0.8 的存檔：手上的 10 堂卡照原價上完，現金和欠課不動，一對一換成新價目；調過價的照比例換算', () => {
    for (const [file, prices] of [['save-0.8.0.txt', [1700, 1550, 1450, 1350]], ['save-0.8.0-priced.txt', [2050, 1950, 1850, 1700]]] as const) {
      const text = readFileSync(`tests/fixtures/${file}`, 'utf8');
      const old = JSON.parse(text).state as GameState;
      const store = new MemoryStore();
      store.set(SAVE_KEY, text);
      const { session, note } = GameSession.resume(store, 'x');
      const s = session.state;
      expect(note).toContain('10、20、30 堂');
      expect([s.day, s.cash, s.schemaVersion, deferredOf(s.members)]).toEqual([old.day, old.cash, 6, deferredOf(old.members)]);
      expect(s.members).toEqual(old.members);
      expect([s.plan.prices.PT, ...s.plan.prices.ptCards]).toEqual(prices);
      expect({ ...s.plan, prices: null }).toEqual({ ...old.plan, prices: null });
      const { engine, state } = runDay(s);
      expect(state.cash - s.cash).toBe(engine.ledger.cashDelta());
      for (const e of engine.ledger.entries.filter((x) => x.category === 'LESSON_CARD')) expect(e.amount).toBe(old.members.find((m) => e.eventId.endsWith(`:${m.id}`))!.creditValue);
      session.persist('PLAN');
      expect(GameSession.resume(store, 'x').note).toBeNull();
    }
  });
  it('三種卡：熟客比較常買大張，新客多半買 10 堂；大張沒有比較便宜就很少人買；調價不會倒掛', () => {
    const p = newGameState('x').plan.prices;
    const share = (q: typeof p, h: number) => { const w = offerWeights(cardOffers(q, 'PT'), h), t = w.reduce((a, b) => a + b, 0); return w.map((x) => Math.round((x / t) * 100)); };
    expect([share(p, 50), share(p, 70), share(p, 95)]).toEqual([[72, 22, 6], [47, 33, 21], [34, 38, 28]]);
    expect(share({ ...p, ptCards: [1550, 1550, 1550] }, 95)[0]).toBeGreaterThan(65);
    for (let i = 0; i < 4; i++) for (const d of [1, -1]) { let q = p; for (let n = 0; n < 60; n++) { q = stepPtPrice(q, i, d); const row = [q.PT, ...q.ptCards]; expect(row).toEqual([...row].sort((a, b) => b - a)); expect(Math.min(...row)).toBeGreaterThanOrEqual(1000); expect(Math.max(...row)).toBeLessThanOrEqual(2400); } }
    expect(cardSaving(p, 'PT')).toBeCloseTo(0.088, 3);
    // 真的跑起來：三種都有人買，帳上收到的錢等於堂數乘每堂價
    const n: Record<number, number> = {};
    for (let k = 0; k < 6; k++) { let s = playDays(`cards-${k}`, STRATEGIES[4]!, 0); for (let d = 0; d < 56; d++) { s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day); const r = runDay(s); for (const m of r.state.members) if (m.kind === 'PT' && m.credits && m.credits === m.cardSize) { n[m.cardSize] = (n[m.cardSize] ?? 0) + 1; expect(m.creditValue).toBe(cardOffers(p, 'PT').find((o) => o.lessons === m.cardSize)!.price); } s = r.state; } }
    expect(Object.keys(n)).toEqual(['10', '20', '30']);
  });
  it('兩個架子：同一格最多兩堂重訓、一塊地板；最多請兩位教練', () => {
    let doubles = 0;
    for (const st of STRATEGIES.filter((x) => x.coach2)) {
      const s = playDays(`cap-${st.name}`, st, 40);
      expect(s.coaches.length).toBe(2);
      playDays(`cap-${st.name}`, st, 40, (x) => {
        expect(checkPlan(x)).toBeNull();
        const e = runDay(x).engine;
        for (let i = 0; i < SLOTS; i++) {
          const at = e.sheet.bookings.filter((b) => b.slot === i);
          const racks = at.filter((b) => b.space === 'RACK').length;
          expect(racks).toBeLessThanOrEqual(x.racks);
          expect(at.filter((b) => b.space === 'FLOOR').length).toBeLessThanOrEqual(1);
          expect(new Set(at.map((b) => b.coachId)).size).toBe(at.length);
          if (racks === 2) doubles++;
        }
      });
    }
    expect(doubles).toBeGreaterThan(20);
    const ses = new GameSession(new MemoryStore(), 'hire3');
    expect(ses.hire('AGANG', 'COMMISSION')).toBeNull();
    expect(ses.hire('MIMI', 'COMMISSION')).toBeNull();
    expect(ses.hire('XIAOTIAN', 'COMMISSION')).toContain('最多');
    expect(ses.dismiss('AGANG')).toContain('合約');
    ses.state.day += 7;
    expect(ses.dismiss('AGANG')).toBeNull();
    expect(ses.state.coaches.map((c) => c.id)).toEqual(['MIMI']);
    ses.state.day += 1;
    ses.suggest();
    expect(ses.startDay()).toBeNull();
  }, 30000);
  it('存檔：寫出系列共通欄位，匯出再匯入一樣；壞檔、別家店的存檔不會蓋掉進度', () => {
    const store = new MemoryStore();
    const ses = new GameSession(store, 'save');
    ses.state = playDays('save', STRATEGIES[4]!, 9);
    ses.persist('PLAN');
    const env = JSON.parse(store.get(SAVE_KEY)!) as SaveEnvelope;
    expect(env.shop).toBe('upstairs-class');
    expect(env.priceBasis).toBe('TW-2026-12-DAY');
    expect(Object.keys(env.summary).sort()).toEqual(['avgProfit7', 'cash', 'day', 'reputation', 'usableCash']);
    const text = exportSave(store)!;
    const other = new MemoryStore();
    expect(importSave(other, text).ok).toBe(true);
    expect(GameSession.resume(other, 'x').session.state).toEqual(ses.state);
    for (const bad of ['', '{}', text.replace('"cash":', '"cash":1'), 'hello']) expect(importSave(store, bad).ok).toBe(false);
    expect(importSave(store, JSON.stringify({ ...env, shop: 'alley-cup' }))).toEqual({ ok: false, reason: 'other_shop' });
    expect(store.get(SAVE_KEY)).toBe(text);
    ses.persist('PLAN');
    store.set(SAVE_KEY, 'broken');
    expect(readSave(store)).toMatchObject({ ok: true, fromBackup: true });
  });
  it('結算最多講三件事，滿月結算數得對', () => {
    for (const st of STRATEGIES) {
      const s = playDays('month', st, 28);
      const x = insights(s, s.reports.at(-1)!);
      expect(x.length).toBeGreaterThan(0);
      expect(x.length).toBeLessThanOrEqual(3);
      const m = monthSummary(s);
      expect(m.totalProfit).toBe(s.reports.reduce((a, r) => a + r.profit, 0));
      expect(15 + m.joined - m.left).toBe(m.members);
    }
  });
});
