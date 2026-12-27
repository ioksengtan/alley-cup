import { beforeEach, describe, expect, it } from 'vitest';
import { newGameState } from '../../src/core/session';
import { StudioSim } from '../../src/core/simulation';
import { suggestSchedule } from '../../src/domain/booking';
import { activeCoachIds } from '../../src/domain/schedule';
import { economy, gearOf, goalDef, ITEM_NAME, map, memberContent, PART_ORDER, SETS, STAGES, validateMap, type Part } from '../../src/domain/content';
import { clash, DayProgram, PART_MOVES, sharedPlan } from '../../src/domain/program';
import { cellKey } from '../../src/domain/pathfinding';
import { DayEngine, runDay } from '../../src/domain/day_engine';
import { playDays, STRATEGIES } from '../../src/dev/strategies';
import type { GameState, ItemKind } from '../../src/domain/types';

const run = (s: GameState) => {
  const sim = new StudioSim(s);
  const bad: string[] = [];
  while (sim.phase !== 'DONE') { sim.step(); if (bad.length < 5) bad.push(...sim.overlaps()); }
  return { sim, bad };
};

// 每一項都要連續算十幾秒，中間讓一下，不然 vitest 等不到回報會當成錯誤
beforeEach(() => new Promise<void>((r) => setTimeout(r, 20)));

describe('現場', () => {
  it('分區沒有漏洞，每個站位都走得到', () => { expect(validateMap()).toEqual([]); });

  it('各種人數的店跑滿一天：沒有人重疊、走進不該去的地方或卡死', () => {
    let spawned = 0, late = 0, maxB = 0;
    for (const [n, st] of STRATEGIES.entries()) {
      for (let i = 0; i < 4; i++) {
        const s = playDays(`floor-${n}-${i}`, st, 6 + i * 14);
        s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day, st.style);
        const { sim, bad } = run(s);
        expect(bad, `${st.name} ${i}`).toEqual([]);
        expect(sim.stats.forced, `${st.name} ${i} 收店後還有人出不去`).toBe(0);
        spawned += sim.stats.spawned; late += sim.stats.late; maxB = Math.max(maxB, sim.stats.maxBlocked);
      }
    }
    console.log({ spawned, late, maxBlockedSec: maxB / 20 });
    expect(late / spawned).toBeLessThan(0.02);
  }, 240000);

  it('三位教練、兩個架子：各用各的，槓的兩端沒有人站進去，教練都到得了位子', () => {
    let both = 0, late = 0, away = 0, classes = 0, missed = 0, came = 0;
    for (const [n, st] of STRATEGIES.filter((x) => x.coach2).entries()) for (let i = 0; i < 12; i++) {
      const s = playDays(`two-${n}-${i}`, st, 20 + i * 5);
      s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day, st.style);
      const sim = new StudioSim(s);
      const was = new Map<string, string>();
      while (sim.phase !== 'DONE') {
        sim.step();
        expect(sim.overlaps()).toEqual([]);
        const up = sim.liftingRacks();
        expect(new Set(up).size).toBe(up.length);
        if (sim.stage > 0 && sim.stage < STAGES - 1 && new Set(sim.people.filter((p) => p.booking.slot === sim.slot && p.state === 'CLASS' && p.booking.space === 'RACK').map((p) => sim.rackOf(p.booking))).size === 2) both++;
        const keep = new Set(up.flatMap((k) => map.racks[k]!.keepOut.map(cellKey)));
        // 正在舉的時候，沒有人「走進」槓的兩端
        for (const a of [...sim.coaches, ...sim.people]) { const k = cellKey(a.cell); if (keep.has(k) && was.get(a.id) !== undefined && was.get(a.id) !== k) away += 1; was.set(a.id, k); }
        if (sim.stage < STAGES && Math.abs(sim.stageProgress - 0.6) < 0.005) for (const c of sim.coaches) if (c.booking) { classes++; if (!c.inPlace) late++; }
      }
      missed += sim.stats.late; came += sim.stats.spawned;
      expect(sim.stats.forced).toBe(0);
    }
    console.log({ both, away, classes, coachLate: late, missed, came });
    expect(missed / came).toBeLessThan(0.005);
    expect(both).toBeGreaterThan(500);
    expect(late / classes).toBeLessThan(0.002);
  }, 180000);

  it('每位學員每堂課都有熱身、四個不同項目、核心，換項目時不搶器材', () => {
    let n = 0, cold = 0, short = 0;
    const why: string[] = [];
    const seen = new Set<string>();
    for (const [k, st] of STRATEGIES.entries()) for (let i = 0; i < 5; i++) {
      const s = playDays(`six-${k}-${i}`, st, 12 + i * 12);
      s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day, st.style);
      const sim = new StudioSim(s);
      const did = new Map<string, { t: number[]; items: string[] }>();
      while (sim.phase !== 'DONE') {
        sim.step();
        if (sim.slot < 0 || sim.stage >= STAGES) continue;
        const spots = new Set<string>();
        for (const p of sim.people) {
          if (p.booking.slot !== sim.slot) continue;
          const d = did.get(p.id) ?? { t: Array(STAGES).fill(0) as number[], items: [] };
          did.set(p.id, d);
          if (p.state !== 'CLASS') continue;
          const { item } = sim.stationOf(p);
          d.t[sim.stage]!++; d.items[sim.stage] = item; seen.add(item);
          // 滑輪架、啞鈴架、雪橇、跳箱、吊環架這些都只有一件
          const gear = gearOf(item);
          if (gear && sim.setOf(p)?.working) { expect(spots.has(gear), gear).toBe(false); spots.add(gear); }
        }
      }
      for (const { t, items } of did.values()) {
        n++;
        if (t[0]! < 20) cold++;
        if (t.slice(1).some((x) => x < 20)) { short++; why.push(`${t.join('/')} ${items.join('>')}`); continue; }
        expect(items[STAGES - 1]).toBe('CORE');
        const mid = items.slice(1, -1);
        expect(new Set(mid).size).toBe(4);
        expect(mid.every((x) => x !== 'WARM' && x !== 'CORE')).toBe(true);
      }
    }
    console.log({ n, cold, short, why: why.join(' | ') });
    expect(cold / n).toBeLessThan(0.03);
    expect(short / n).toBeLessThan(0.005);
    // 弓箭步只排在三個人以上的六站循環
    expect([...seen].sort()).toEqual(Object.keys(ITEM_NAME).filter((k) => k !== 'LUNGE').sort());
  }, 180000);

  it('每個項目都是一個動作做四組：團課兩人做同一個動作、輪流休息，一對一組間休息', () => {
    let people = 0, items = 0, full = 0, pairItems = 0, rest = 0, restIn = 0;
    const lost: Record<string, number> = {}, away: Record<string, number> = {};
    for (const [k, st] of STRATEGIES.entries()) for (let i = 0; i < 4; i++) {
      const s = playDays(`sets-${k}-${i}`, st, 12 + i * 14);
      s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day, st.style);
      const sim = new StudioSim(s);
      // 每位會員、每個項目、每一組：真的在做幾個 tick
      const done = new Map<string, number[][]>();
      while (sim.phase !== 'DONE') {
        sim.step();
        if (sim.slot < 0 || sim.stage < 1 || sim.stage >= STAGES - 1) continue;
        const byClass = new Map<string, typeof sim.people>();
        for (const p of sim.people) if (p.booking.slot === sim.slot) byClass.set(p.booking.id, [...(byClass.get(p.booking.id) ?? []), p]);
        for (const ps of byClass.values()) {
          const info = ps.map((p) => sim.setOf(p)!);
          expect(info.every(Boolean)).toBe(true);
          if (ps.length === 2) {
            expect(sim.stationOf(ps[0]!).item).toBe(sim.stationOf(ps[1]!).item);
            // 開始以後永遠是一個做、一個休息，而且是同一組
            if (sim.turnNow >= 0) { expect(info[0]!.working).not.toBe(info[1]!.working); expect(info[0]!.set).toBe(info[1]!.set); pairItems++; }
          }
          // 換手後，休息的人很快就站在旁邊的位子上，不會一直在走
          if (ps.length === 2 && sim.turnNow >= 0 && Math.abs(info[0]!.progress - 14 / 26) < 0.01) { const i = info[0]!.working ? 1 : 0; const p = ps[i]!; const first = i === 1 && info[1]!.set === 1; /* 第一組還沒輪到第二位，可能還在走過來 */ if (!first) rest++; if (first) { /* 不算 */ } else if (p.state === 'CLASS' && cellKey(p.cell) === cellKey(sim.stationOf(p).rest!)) restIn++; else { const k = `${sim.stationOf(p).item} ${cellKey(p.cell)} ${p.state} ${info[i]!.set} ${i}`; away[k] = (away[k] ?? 0) + 1; } }
          for (const [n, p] of ps.entries()) {
            const d = done.get(p.id) ?? [1, 2, 3, 4].map(() => Array(SETS).fill(0) as number[]);
            done.set(p.id, d);
            if (info[n]!.working && p.state === 'CLASS') { expect(p.cell).toEqual(sim.stationOf(p).member); d[sim.stage - 1]![info[n]!.set - 1]!++; }
          }
        }
      }
      for (const d of done.values()) { people++; for (const [j, it] of d.entries()) { items++; if (it.every((t) => t >= 10)) full++; else lost[`${j + 1}:${it.join('/')}`] = (lost[`${j + 1}:${it.join('/')}`] ?? 0) + 1; } }
    }
    console.log({ people, items, full, rest, restIn, pairTicks: pairItems, lost: Object.entries(lost).slice(0, 12).join(' '), away: Object.entries(away).join(' ') });
    expect(pairItems).toBeGreaterThan(1000);
    expect(full / items).toBeGreaterThan(0.995);
    expect(rest).toBeGreaterThan(500);
    expect(restIn / rest).toBeGreaterThan(0.99);
  }, 240000);

  it('熱身和核心都在瑜伽墊上；三個人以內用固定的三張，第四個人才臨時鋪，下課就收', () => {
    let temp = 0, max = 0;
    for (const [k, st] of STRATEGIES.entries()) for (let i = 0; i < 3; i++) {
      const s = playDays(`mats-${k}-${i}`, st, 15 + i * 18);
      s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day, st.style);
      const sim = new StudioSim(s);
      while (sim.phase !== 'DONE') {
        sim.step();
        if (sim.slot < 0) continue;
        const on = sim.people.filter((p) => p.booking.slot === sim.slot && p.state === 'CLASS' && ['WARM', 'CORE'].includes(sim.stationOf(p).item) && sim.stage < STAGES);
        const used = on.map((p) => sim.stationOf(p).mat!);
        expect(new Set(used).size).toBe(used.length);
        max = Math.max(max, on.length);
        const booked = sim.engine.sheet.bookings.filter((b) => b.slot === sim.slot).reduce((a, b) => a + b.memberIds.length + b.leadIds.length, 0);
        const extra = sim.tempMats();
        if (extra.length) temp++;
        if (booked <= map.mats.fixed && sim.stage < STAGES - 1) expect(extra).toEqual([]);
        if (sim.stage >= 1 && sim.stage < STAGES - 1) expect(extra).toEqual([]);
      }
    }
    console.log({ temp, max });
    expect(temp).toBeGreaterThan(50);
  }, 240000);

  it('團課上限調回六個人時，六站循環還能用：沒有人重疊，四個項目都做完', () => {
    const keep = economy.groupMax;
    try {
      economy.groupMax = 6;
      for (let i = 0; i < 4; i++) {
        const s = playDays(`ring-${i}`, STRATEGIES[13]!, 30);
        const sim = new StudioSim(s);
        const did = new Map<string, Set<string>>();
        while (sim.phase !== 'DONE') {
          sim.step();
          expect(sim.overlaps()).toEqual([]);
          if (sim.slot >= 0 && sim.stage < STAGES) for (const p of sim.people) if (p.booking.slot === sim.slot && p.state === 'CLASS') did.set(p.id, (did.get(p.id) ?? new Set()).add(sim.stationOf(p).item));
        }
        for (const d of did.values()) expect(d.size).toBeGreaterThanOrEqual(5);
      }
    } finally { economy.groupMax = keep; }
  }, 180000);

  it('每堂課照學員的計畫上：腿、背、手由大到小，核心最後；同一位學員隔堂會換動作', () => {
    const partOf = (it: ItemKind, p: Part): boolean => PART_MOVES[p].includes(it);
    const last = new Map<string, string>();
    let lessons = 0, listed = 0, items = 0, changed = 0, again = 0, squat = 0, duo = 0;
    for (const [n, st] of STRATEGIES.entries()) {
      let s = playDays(`plan-${n}`, st, 10);
      for (let d = 0; d < 14; d++) {
        s.plan.schedule = suggestSchedule(s, activeCoachIds(s), s.day, st.style);
        const e = new DayEngine(s);
        const who = (id: string) => { const m = e.member(id); return m ? { goal: m.goal, lessons: m.lessons } : { goal: e.lead(id)!.goal, lessons: 0 }; };
        const prog = new DayProgram(() => e.sheet.bookings, who);
        for (const b of e.sheet.bookings) {
          const got = prog.itemsOf(b), plan = prog.planOf(b), ids = [...b.memberIds, ...b.leadIds];
          lessons++;
          if (new Set(ids.map((id) => who(id).goal)).size === 1) expect(plan).toEqual(goalDef(who(ids[0]!).goal).plan);
          expect(got.length).toBe(4);
          expect(new Set(got.map((x) => x.item)).size).toBe(4);
          // 順序固定：照部位的先後，第一項一定是腿，而且每一項都是那個部位的動作
          const at = plan.map((x) => PART_ORDER.indexOf(x.part));
          expect(at).toEqual([...at].sort((x, y) => x - y)); expect(plan[0]!.part).toBe('LEG');
          for (const [k, x] of got.entries()) { items++; const inPlan = plan[k]!.moves.includes(x.item) || (k === 0 && x.item === 'SQUAT'); if (inPlan) listed++; expect(inPlan || partOf(x.item, plan[k]!.part), `${plan[k]!.part} ${x.item}`).toBe(true); }
          if (b.space === 'RACK') { squat++; expect(got[0]!.item).toBe('SQUAT'); } else expect(got.some((x) => x.item === 'SQUAT')).toBe(false);
          if (b.kind === 'GROUP') { duo++; expect(got.every((x) => x.rest.length === 2)).toBe(true); }
          if (b.kind === 'PT') { const key = `${n}:${ids[0]}`, now = got.map((x) => x.item).join('>'); const was = last.get(key); if (was) { again++; if (was !== now) changed++; } last.set(key, now); }
        }
        for (const slot of new Set(e.sheet.bookings.map((b) => b.slot))) {
          const all = e.sheet.bookings.filter((b) => b.slot === slot);
          for (let k = 0; k < 4; k++) for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) expect(clash(prog.itemsOf(a)[k]!, a.kind === 'GROUP', prog.itemsOf(b)[k]!, b.kind === 'GROUP')).toBe(false);
        }
        s = runDay(s).state;
      }
    }
    console.log({ lessons, items, listed, squat, duo, again, changed });
    expect(changed / again).toBeGreaterThan(0.9);
    expect(listed / items).toBeGreaterThan(0.93);
  }, 240000);

  it('兩個人目標不同時，先留兩份計畫都有的部位，再補到四個', () => {
    const parts = (...g: string[]) => sharedPlan(g).map((x) => x.part).join('>');
    expect(memberContent.goals.map((g) => parts(g.id))).toEqual(['LEG>HIP>BACK>ARM', 'LEG>BACK>ARM>ABS', 'LEG>HIP>BACK>CARDIO', 'LEG>BACK>ARM>CARDIO']);
    expect([parts('POWER', 'DESK'), parts('POWER', 'HIKE'), parts('POWER', 'FIT'), parts('DESK', 'HIKE'), parts('DESK', 'FIT'), parts('HIKE', 'FIT')]).toEqual(['LEG>HIP>BACK>ARM', 'LEG>HIP>BACK>ARM', 'LEG>BACK>ARM>CARDIO', 'LEG>BACK>ARM>CARDIO', 'LEG>BACK>ARM>CARDIO', 'LEG>BACK>ARM>CARDIO']);
    for (const a of memberContent.goals) for (const b of memberContent.goals) { expect(parts(a.id, b.id)).toBe(parts(b.id, a.id)); expect(parts(a.id, b.id).startsWith('LEG>')).toBe(true); }
  });

  it('時鐘跟著課走：熱身到 :05、每個項目 12.5 分鐘、核心到整點', () => {
    const sim = new StudioSim(newGameState('clock'));
    const at: number[] = [];
    let last = -1, prev = 0;
    while (sim.slot < 1) { sim.step(); expect(sim.hour).toBeGreaterThanOrEqual(prev - 1e-9); prev = sim.hour; if (sim.slot === 0 && sim.stage !== last) { last = sim.stage; at.push(Math.round((sim.hour - 12) * 600) / 10); } }
    expect(at.map((x) => Math.round(x * 2) / 2)).toEqual([0, 5, 17.5, 30, 42.5, 55, 60]);
  });

  it('現場演出不影響帳：跟不演現場直接跑的結果完全一樣', () => {
    for (let i = 0; i < 6; i++) {
      const s = i % 2 ? playDays(`same-${i}`, STRATEGIES[i === 3 ? 13 : 4]!, 30) : newGameState(`same-${i}`);
      expect(run(s).sim.result).toEqual({ state: runDay(s).state, report: runDay(s).report });
    }
  });
});
