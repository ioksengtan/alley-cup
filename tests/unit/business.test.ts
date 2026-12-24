import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GameSession } from '../../src/core/session';
import { DaySim, replayDay } from '../../src/core/simulation';
import { makeBot } from '../../src/dev/bot';
import { bottleneck, busyList, investResults, monthSummary } from '../../src/domain/business';
import { adGuests, expectedCandidates, rushExtraCandidates } from '../../src/domain/customers';
import { autoPlan, checkPlan, forecast, STOCK_IDS, suggestPurchase, thinAfterInvest } from '../../src/domain/daily_plan';
import { AD_IDS, adAfterDay, adBoost, ALL_SHOPS, buildBlocked, JOBS, runningAd, setClerks, shopContent } from '../../src/domain/shop';
import type { AdId, ClerkJob, DayPlan, DayRow, UpgradeId } from '../../src/domain/types';
import { SAVE_KEY } from '../../src/persistence/game_save';
import { MemoryStore } from '../../src/persistence/save_store';
import { content, newSession } from '../helpers/fixtures';

const up = content.shop.upgrades;
const zero = () => Object.fromEntries(STOCK_IDS.map((id) => [id, 0])) as DayPlan['purchase'];

/** 第 2 天、有這麼多錢、有這些擴充的店。 */
function shopOf(upgrades: UpgradeId[] = [], cash = 1_000_000, seed = 'biz'): GameSession {
  const s = newSession(seed);
  s.state.day = 2;
  s.state.cash = cash;
  s.state.upgrades = upgrades.map((id) => ({ id, day: 1 }));
  s.goToPlan();
  return s;
}
function play(s: GameSession) {
  const r = s.confirmPlan(s.draft);
  if (!r.ok) throw new Error(r.reason);
  s.sim!.runUntilDone(20000, makeBot({ prep: true }));
  const rep = s.commitDay();
  s.goToPlan();
  return rep;
}

describe('多位店員', () => {
  it('原店最多 2 位、加大店面 3 位；同一種工作只能一位', () => {
    const s = shopOf();
    setClerks(s.draft, ['CASHIER', 'GRIND']);
    expect(checkPlan(content, s.state, s.draft).ok).toBe(true);
    setClerks(s.draft, ['CASHIER', 'GRIND', 'FLOOR']);
    expect(checkPlan(content, s.state, s.draft)).toMatchObject({ ok: false, reason: expect.stringContaining('最多請 2 位') });
    setClerks(s.draft, ['CASHIER', 'CASHIER']);
    expect(checkPlan(content, s.state, s.draft).ok).toBe(false);
    const big = shopOf(['SEATS', 'HALL']);
    setClerks(big.draft, ['CASHIER', 'GRIND', 'FLOOR']);
    expect(checkPlan(content, big.state, big.draft).ok).toBe(true);
  });

  it('每位各付一天 2,050，隔天沿用班表；每位都有做事', () => {
    const s = shopOf(['SEATS', 'DUAL', 'HALL']);
    setClerks(s.draft, ['CASHIER', 'SERVER', 'STEAM']);
    const r = play(s);
    expect(r.wage).toBe(3 * 2050);
    expect(r.cashEnd).toBe(r.cashStart + r.revenue - r.fixed - 3 * 2050);
    for (const j of ['CASHIER', 'SERVER', 'STEAM'] as const) expect(r.metrics.staff![j]!.tasks, j).toBeGreaterThan(3);
    expect(s.draft.clerks).toEqual(['CASHIER', 'SERVER', 'STEAM']);
  });

  it('付不出薪水時最後排的先休息、報告寫出來，班表留著，有錢了自動回來', () => {
    const s = shopOf([], 1_000_000);
    setClerks(s.draft, ['CASHIER', 'GRIND']);
    play(s);
    s.state.cash = 9500;
    s.goToPlan();
    const p = autoPlan(content, s.state);
    expect(p.clerks!.length).toBeLessThan(2);
    expect(p.roster).toEqual(['CASHIER', 'GRIND']);
    s.draft = p;
    const r = play(s);
    expect(r.resting).toContain('GRIND');
    s.state.cash = 1_000_000;
    s.goToPlan();
    expect(s.draft.clerks).toEqual(['CASHIER', 'GRIND']);
  });

  it('出餐店員會拿濃縮、交餐，店長完全不碰出餐台也賣得出去', () => {
    const s = shopOf();
    setClerks(s.draft, ['CASHIER', 'SERVER']);
    s.confirmPlan(s.draft);
    const bot = makeBot({ prep: true });
    let touched = 0;
    s.sim!.runUntilDone(20000, (x) => {
      bot(x);
      if (x.player.action?.kind === 'DELIVER') touched++;
    });
    expect(s.sim!.metrics.delivered).toBeGreaterThan(5);
    expect(touched).toBe(0);
  });
});

describe('擴店', () => {
  it('加大店面要先有座位或雙頭機；同一天可以一起完工；已經有的不能再買', () => {
    const s = shopOf();
    expect(buildBlocked(content, s.state, {}, 'HALL')).toContain('要先有');
    expect(buildBlocked(content, s.state, { build: ['SEATS'] }, 'HALL')).toBeNull();
    const own = shopOf(['SEATS']);
    expect(buildBlocked(content, own.state, {}, 'SEATS')).toBe('已經有了');
  });

  it('買了當天就開新店：付一次錢、固定費和座位跟著變，錢記在投資、不算進利潤', () => {
    const s = shopOf([], 200_000);
    s.draft.build = ['SEATS'];
    s.draft.purchase = suggestPurchase(content, s.state, s.draft.lattePrice, s.draft);
    const before = s.state.cash;
    expect(s.confirmPlan(s.draft).ok).toBe(true);
    expect(before - s.state.cash).toBeGreaterThanOrEqual(up.SEATS.cost);
    expect(s.sim!.tables).toHaveLength(4);
    expect(s.sim!.cleanCups).toBe(content.economy.cleanCups + 4);
    s.sim!.runUntilDone(20000, makeBot());
    const r = s.commitDay();
    expect(r.fixed).toBe(content.economy.fixedCostPerDay + up.SEATS.fixedPerDay);
    expect(r.invest).toBe(up.SEATS.cost);
    expect(r.profit).toBe(r.revenue - r.cogs - r.waste - r.fixed);
    expect(s.state.upgrades).toEqual([{ id: 'SEATS', day: 2 }]);
    // 隔天不會再付一次
    s.goToPlan();
    const cash = s.state.cash;
    s.draft.purchase = zero();
    s.confirmPlan(s.draft);
    expect(s.state.cash).toBe(cash);
  });

  it('投資後付得出今天的固定費和薪水、也有最少的料才准買；不到三天的錢會提醒', () => {
    const s = shopOf([], up.SEATS.cost + 5000);
    s.draft.build = ['SEATS'];
    s.draft.purchase = zero();
    expect(checkPlan(content, s.state, s.draft)).toMatchObject({ ok: false, reason: expect.stringContaining('太少') });
    s.draft.purchase = { ...zero(), BEAN: 4, TAKEOUT_CUP: 4 };
    expect(checkPlan(content, s.state, s.draft).ok).toBe(true);
    expect(thinAfterInvest(content, s.state, s.draft)).toBe(true);
    s.state.cash = up.SEATS.cost + 500;
    expect(checkPlan(content, s.state, s.draft)).toMatchObject({ ok: false, reason: expect.stringContaining('現金不夠投資') });
  });

  it('擴店多來的客人是另外加的：原本那批客人的時間和口味都不變', () => {
    const cands = (ups: UpgradeId[]) => {
      const s = shopOf(ups, 1_000_000, 'same');
      s.draft.purchase = zero();
      s.confirmPlan(s.draft);
      return s.sim!.candidates;
    };
    const base = cands([]);
    for (const ups of ALL_SHOPS.slice(1)) {
      const now = cands(ups);
      const extra = ups.reduce((a, u) => a + up[u].guests.count, 0);
      expect(now).toHaveLength(base.length + extra);
      const byId = new Map(now.map((c) => [c.id, c]));
      for (const c of base) expect(byId.get(c.id)).toEqual(c);
    }
  });
});

describe('廣告', () => {
  it('一次一種；7 天內重複打效果減半；跑完就停', () => {
    const s = shopOf();
    s.draft.ad = 'FLYER';
    play(s);
    expect(s.state.ad).toMatchObject({ id: 'FLYER', daysDone: 1, factor: 1 });
    expect(checkPlan(content, s.state, { ...s.draft, ad: 'SOCIAL' })).toMatchObject({ ok: false, reason: expect.stringContaining('還在跑') });
    play(s);
    play(s);
    expect(s.state.ad).toBeNull();
    s.draft.ad = 'FLYER';
    expect(runningAd(content, s.state, s.draft)!.factor).toBe(0.5);
    expect(adBoost(content, runningAd(content, s.state, s.draft))).toBeCloseTo(0.125);
  });

  it('廣告的客人照比例加在原本客人上，報告分得出來', () => {
    for (const id of AD_IDS) {
      const s = shopOf(['SEATS'], 1_000_000, `ad-${id}`);
      s.draft.ad = id;
      s.draft.purchase = suggestPurchase(content, s.state, s.draft.lattePrice, s.draft);
      const run = runningAd(content, s.state, s.draft);
      const want = adGuests(content, s.state.reputation, run);
      expect(want).toBe(Math.round((expectedCandidates(content, s.state.reputation) + rushExtraCandidates(content, s.state.reputation)) * content.shop.ads[id].boost[0]!));
      s.confirmPlan(s.draft);
      expect(s.sim!.candidates.filter((c) => c.ad)).toHaveLength(want);
      s.sim!.runUntilDone(20000, makeBot({ prep: true }));
      const r = s.commitDay();
      expect(r.metrics.ad!.came).toBeLessThanOrEqual(want);
      expect(r.metrics.ad!.served + r.metrics.ad!.lost).toBe(r.metrics.ad!.came);
      expect(r.adRun!.id).toBe(id);
    }
  });

  it('保底開店時廣告暫停、不倒扣天數', () => {
    const s = shopOf();
    s.state.ad = { id: 'FOODIE', boughtDay: 1, daysDone: 2, factor: 1 };
    s.state.cash = 0;
    s.draft = autoPlan(content, s.state);
    expect(s.draft.rescue).toBe(true);
    play(s);
    expect(s.state.ad).toMatchObject({ daysDone: 2 });
    let run = s.state.ad;
    for (let i = 0; i < 3; i++) run = adAfterDay(content, run!)!;
    expect(run).toBeNull();
  });
});

describe('亂花錢也卡不死', () => {
  it('有什麼買什麼、請滿人、客人剩一半：28 天內現金不變負，每天都開得了店', () => {
    const poor = structuredClone({ ...content, base: undefined, upgrades: [] }) as typeof content;
    delete (poor as { base?: unknown }).base;
    poor.customers.demand.B *= 0.5;
    poor.customers.demand.rushExtraPerStar *= 0.5;
    for (const [seed, team] of [['waste-a', ['STEAM', 'FLOOR']], ['waste-b', []]] as [string, ClerkJob[]][]) {
      const s = new GameSession(poor, new MemoryStore(), seed);
      s.state.tutorialDone = true;
      s.state.cash = 45_000;
      s.goToPlan();
      for (let d = 1; d <= 28; d++) {
        const p = s.draft;
        setClerks(p, team);
        for (const id of ['SEATS', 'DUAL', 'HALL'] as const) {
          if (buildBlocked(poor, s.state, p, id)) continue;
          p.build = [...(p.build ?? []), id];
          if (!checkPlan(poor, s.state, p).ok) p.build.pop();
        }
        for (const id of ['FOODIE', 'SOCIAL'] as AdId[]) if (!s.state.ad && !p.ad && checkPlan(poor, s.state, { ...p, ad: id }).ok) p.ad = id;
        const plan = checkPlan(poor, s.state, p).ok ? p : autoPlan(poor, s.state);
        expect(s.confirmPlan(plan), `Day ${d}`).toEqual({ ok: true });
        s.sim!.runUntilDone(20000, makeBot());
        s.commitDay();
        expect(s.state.cash, `Day ${d}`).toBeGreaterThanOrEqual(0);
        s.goToPlan();
      }
      expect(s.state.day).toBe(29);
      expect(s.state.history).toHaveLength(28);
      expect(Object.keys(s.state.reports).length).toBeLessThanOrEqual(8); // 日報只留最近幾天，存檔才不會越來越大
    }
  }, 60000);

  it('擴店後連固定費都付不出來，照樣能保底開店', () => {
    const s = shopOf(['SEATS', 'DUAL', 'HALL'], 2000);
    expect(s.canRescue).toBe(true); // 固定費 1,538 + 700
    s.draft = autoPlan(content, s.state);
    const r = play(s);
    expect(r.rescue).toBe(true);
    expect(r.cashEnd).toBeGreaterThanOrEqual(0);
  });
});

describe('經營報告', () => {
  it('預報含擴店和廣告的客人', () => {
    const base = forecast(content, 3, 80);
    const big = forecast(shopContent(content, ['SEATS', 'DUAL', 'HALL']), 3, 80, { id: 'FOODIE', boughtDay: 1, daysDone: 0, factor: 1 });
    expect(big.high).toBeGreaterThan(base.high + 15);
    expect(big.consumption.BEAN).toBeGreaterThan(base.consumption.BEAN * 1.5);
  });

  it('一個人顧店走掉很多客人時，會指出店長忙不過來、花最多時間的工作', () => {
    let hit = 0;
    for (let i = 0; i < 6; i++) {
      const r = play(shopOf(['SEATS'], 1_000_000, `busy${i}`));
      expect(busyList(content, r)[0]).toMatchObject({ name: '店長' });
      for (const b of busyList(content, r)) expect(b.pct).toBeLessThanOrEqual(100);
      if (/店長 \d+% 的時間都在忙/.test(bottleneck(content, r).detail)) hit++;
    }
    expect(hit).toBeGreaterThanOrEqual(3);
  });

  it('投資成效：完工前後平均比一比；多賺才算回本天數', () => {
    const row = (day: number, profit: number, over: Partial<DayRow> = {}): DayRow => ({ day, revenue: 0, profit, cash: 0, star: 3, rep: 3, guests: 0, lost: 0, clerks: 1, invest: 0, ...over });
    const s = shopOf();
    s.state.upgrades = [{ id: 'SEATS', day: 4 }];
    s.state.history = [row(1, 7000), row(2, 7000), row(3, 7000), row(4, 9000, { invest: 30000 }), row(5, 10000)];
    s.state.day = 6;
    expect(investResults(content, s.state)).toEqual([{ id: 'SEATS', day: 4, before: 7000, after: 9500, payback: 12, mixed: false }]);
    s.state.history[4]!.clerks = 2;
    s.state.history[4]!.profit = 4000;
    expect(investResults(content, s.state)[0]).toMatchObject({ payback: null, mixed: true });
  });

  it('滿月結算：只有第 28、56…天、而且紀錄完整才有', () => {
    const rows = Array.from({ length: 56 }, (_, i): DayRow => ({ day: i + 1, revenue: 100, profit: i + 1, cash: i, star: 3, rep: 3, guests: 1, lost: 0, clerks: 0, invest: i === 3 ? 500 : 0 }));
    expect(monthSummary(content, rows, 27)).toBeNull();
    expect(monthSummary(content, rows.slice(5), 28)).toBeNull();
    expect(monthSummary(content, rows, 28)).toMatchObject({ month: 1, from: 1, to: 28, revenue: 2800, invest: 500, firstWeek: 4, lastWeek: 25, cash: 27 });
    expect(monthSummary(content, rows, 56)).toMatchObject({ month: 2, from: 29, invest: 0 });
  });
});

describe('存檔', () => {
  it('擴店、廣告、班表、紀錄存得住；營業途中重整回到同一間店；重玩那天會退回投資的錢', () => {
    const store = new MemoryStore();
    const s = new GameSession(content, store, 'keep');
    s.state.tutorialDone = true;
    s.state.cash = 300_000;
    s.goToPlan();
    s.draft.build = ['SEATS', 'HALL'];
    s.draft.ad = 'SOCIAL';
    setClerks(s.draft, ['CASHIER', 'GRIND', 'FLOOR']);
    expect(s.confirmPlan(s.draft)).toEqual({ ok: true });
    const mid = GameSession.resume(content, store, 'x').session;
    expect(mid.sim!.tables).toHaveLength(5);
    expect(mid.sim!.clerks.map((c) => c.job)).toEqual(['CASHIER', 'GRIND', 'FLOOR']);
    s.sim!.runUntilDone(20000, makeBot());
    s.commitDay();
    const after = GameSession.resume(content, store, 'x').session;
    expect(after.state).toEqual(s.state);
    expect(after.state.history).toHaveLength(1);
    s.replayLatest();
    expect(s.state).toMatchObject({ cash: 300_000, upgrades: [], ad: null });
    expect(s.draft.build).toEqual(['SEATS', 'HALL']);
  });

  it('用真的舊版做出來的存檔（0.4.1、0.5.1、0.6.0）都讀得進來、接著開得了店', () => {
    for (const v of ['0.4.1', '0.5.1', '0.6.0']) {
      for (const stage of ['plan', 'opening']) {
        const store = new MemoryStore();
        store.set(SAVE_KEY, readFileSync(resolve(process.cwd(), `tests/fixtures/save-${v}-${stage}.json`), 'utf8'));
        const res = GameSession.resume(content, store, 'x');
        const s = res.session;
        const tag = `${v} ${stage}`;
        expect(res.resumed, tag).toBe(true);
        expect(s.state.day, tag).toBe(4);
        expect(s.state, tag).toMatchObject({ upgrades: [], ad: null });
        expect(s.state.history!.length, tag).toBe(v === '0.6.0' ? 3 : 0); // 只有整天金額的日報能放進逐日紀錄
        if (stage === 'plan') {
          // 0.6.0 的洗杯、0.5.1 的補貨店員接成外場
          expect(s.draft.clerks, tag).toEqual(v === '0.4.1' ? [] : ['FLOOR']);
          expect(s.confirmPlan(autoPlan(content, s.state)), tag).toEqual({ ok: true });
        }
        s.sim!.runUntilDone(20000, makeBot());
        const r = s.commitDay();
        expect(r.day, tag).toBe(4);
        expect(bottleneck(content, r).title.length, tag).toBeGreaterThan(0);
        s.goToPlan();
        expect(checkPlan(content, s.state, autoPlan(content, s.state)).ok, tag).toBe(true);
      }
    }
  }, 30000);
});

describe('重播', () => {
  it('擴店、廣告、三位店員的一天，照指令重播結果完全相同', () => {
    const s = shopOf(['SEATS', 'DUAL', 'HALL'], 1_000_000, 'rp');
    s.draft.ad = 'FOODIE';
    setClerks(s.draft, ['CASHIER', 'SERVER', 'STEAM']);
    s.draft.purchase = suggestPurchase(content, s.state, s.draft.lattePrice, s.draft);
    s.confirmPlan(s.draft);
    const sim: DaySim = s.sim!;
    sim.runUntilDone(20000, makeBot({ prep: true }));
    const again = replayDay(content, sim.opening, sim.plan, sim.commandLog);
    expect(again.report).toEqual(sim.report);
    expect(JOBS).toHaveLength(5);
  });
});
