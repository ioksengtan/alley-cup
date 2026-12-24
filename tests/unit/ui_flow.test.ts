// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorldHooks } from '../../src/presentation/world_scene';
import { GameSession } from '../../src/core/session';
import { makeBot } from '../../src/dev/bot';
import { MemoryStore } from '../../src/persistence/save_store';
import { content } from '../helpers/fixtures';

let hooks: WorldHooks | null = null;
vi.mock('../../src/presentation/world_scene', () => ({
  createGame: (_el: HTMLElement, h: WorldHooks) => {
    hooks = h;
    return {};
  },
}));

const { App } = await import('../../src/ui/app');

const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script type="module"'));
const click = (id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}: ${document.getElementById('overlay')?.textContent?.slice(0, 200)}`);
  (el as HTMLButtonElement).click();
};

/** 模擬 Phaser 的每幀：跑 tick、再呼叫 afterFrame。 */
function playDay(maxFrames = 20000): void {
  const bot = makeBot();
  for (let i = 0; i < maxFrames; i++) {
    const sim = hooks!.getSim();
    if (!sim) return;
    for (let k = 0; k < 3 && sim.phase !== 'DONE'; k++) {
      bot(sim);
      sim.step();
    }
    hooks!.afterFrame(3);
    if (!document.getElementById('overlay')!.hidden) return;
  }
  throw new Error('day did not end');
}

describe('介面流程（jsdom，Phaser 以假物件代替）', () => {
  beforeEach(() => {
    document.body.innerHTML = body;
    hooks = null;
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 200));
  });

  it('標題 → 計畫 → 教學 → 營業 → 結算，連玩三天，重整後能繼續', () => {
    const store = new MemoryStore();
    new App(content, store, { seed: 'ui-1', dev: false });
    expect(document.getElementById('overlay')!.textContent).toContain('巷口一杯');
    expect(document.getElementById('overlay')!.textContent).toContain('不能存檔'); // MemoryStore
    click('t-new');
    expect(document.getElementById('overlay')!.textContent).toContain('Day 1 開店計畫');
    click('pl-go');
    expect(document.getElementById('overlay')!.hidden).toBe(true);
    // 教學橫幅
    hooks!.afterFrame(0);
    expect(document.getElementById('banner')!.textContent).toContain('教學');
    playDay();
    expect(document.getElementById('overlay')!.textContent).toContain('Day 1 結算');
    expect(document.getElementById('overlay')!.textContent).toMatch(/眼前賣給 \d+ 位客人、收 \$[\d,]+，代表全天約 \d+ 位/);
    for (let d = 2; d <= 3; d++) {
      click('r-next');
      expect(document.getElementById('overlay')!.textContent).toContain(`Day ${d} 開店計畫`);
      // 改拿鐵價格
      click('pl-pinc');
      click('pl-go');
      playDay();
      expect(document.getElementById('overlay')!.textContent).toContain(`Day ${d} 結算`);
    }
    expect(document.getElementById('overlay')!.textContent).toContain('經營');
    expect(document.getElementById('overlay')!.textContent).toContain('最近 3 天');

    // 重新整理：同一個存檔繼續 Day 4
    document.body.innerHTML = body;
    new App(content, store, { seed: 'other', dev: false });
    click('t-continue');
    expect(document.getElementById('overlay')!.textContent).toContain('Day 3 結算');
  }, 30000);

  it('暫停會凍結時鐘；重玩今天回到計畫頁', () => {
    const store = new MemoryStore();
    new App(content, store, { seed: 'ui-2', dev: false });
    click('t-new');
    click('pl-go');
    const sim = hooks!.getSim()!;
    sim.enqueue({ type: 'SKIP_TUTORIAL' });
    for (let i = 0; i < 100; i++) sim.step();
    hooks!.afterFrame(0);
    expect(document.getElementById('st-time')!.textContent).toMatch(/\d:\d\d/);
    click('btn-pause');
    expect(hooks!.clock.isPaused).toBe(true);
    expect(hooks!.clock.advance(30000)).toBe(0);
    click('p-resume');
    expect(hooks!.clock.isPaused).toBe(false);
    click('btn-pause');
    click('p-restart');
    click('p-restart-yes');
    expect(document.getElementById('overlay')!.textContent).toContain('Day 1 開店計畫');
  });

  it('HUD 顯示訂單卡與手上物品', () => {
    new App(content, new MemoryStore(), { seed: 'ui-3', dev: false });
    click('t-new');
    click('pl-go');
    const sim = hooks!.getSim()!;
    // 教學第一位客人進來後接單
    for (let i = 0; i < 40; i++) sim.step();
    sim.enqueue({ type: 'INTERACT', target: 'CASHIER' });
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    for (let i = 0; i < 200; i++) sim.step();
    hooks!.afterFrame(0);
    expect(document.getElementById('orders')!.textContent).toContain('#1 美式');
    expect(document.getElementById('banner')!.textContent).toMatch(/咖啡粉|磨豆/);
  });
});

describe('置物檯與店員的介面', () => {
  beforeEach(() => {
    document.body.innerHTML = body;
    hooks = null;
    let t = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 200));
  });
  const job = (id: string) => document.querySelector<HTMLButtonElement>(`[data-job="${id}"]`)!;

  it('計畫頁選店員、看得到日薪；營業中能點置物檯那格、能讓我接手；結算列出日薪', () => {
    new App(content, new MemoryStore(), { seed: 'ui-clerk', dev: false });
    click('t-new');
    job('GRIND').click();
    expect(job('GRIND').getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('overlay')!.textContent).toContain('店員薪水（磨豆');
    job('GRIND').click(); // 再點一下取消
    expect(job('GRIND').getAttribute('aria-pressed')).toBe('false');
    job('CASHIER').click();
    click('pl-go');
    const sim = hooks!.getSim()!;
    expect(sim.clerk!.job).toBe('CASHIER');
    sim.enqueue({ type: 'SKIP_TUTORIAL' });
    for (const target of ['GRINDER', 'GRINDER'] as const) sim.enqueue({ type: 'INTERACT', target });
    for (let i = 0; i < 160; i++) sim.step();
    hooks!.afterFrame(0);
    const slots = () => [...document.querySelectorAll<HTMLButtonElement>('#helpers [data-slot]')];
    expect(slots()).toHaveLength(3);
    expect(slots()[1]!.textContent).toBe('放這格');
    slots()[1]!.click();
    for (let i = 0; i < 100; i++) sim.step();
    hooks!.afterFrame(0);
    expect(sim.holdItem(1)?.kind).toBe('GROUNDS');
    expect(slots()[1]!.textContent).toContain('咖啡粉');
    document.querySelector<HTMLButtonElement>('[data-clerk="CASHIER"]')!.click();
    sim.step();
    hooks!.afterFrame(0);
    expect(sim.clerk!.paused).toBe(true);
    expect(document.querySelector('[data-clerk="CASHIER"]')!.textContent).toContain('回來收銀');
    playDay();
    expect(document.getElementById('overlay')!.textContent).toContain('店員薪水（收銀）');
  }, 20000);

  it('自動營業：打開後完全不碰畫面一直跑，停在滿月那天的結算；設定會記住', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    try {
      const store = new MemoryStore();
      const short = { ...content, shop: { ...content.shop, monthDays: 3 } }; // 測試用 3 天當一個月
      new App(short, store, { seed: 'ui-auto', dev: false });
      click('t-auto');
      click('t-new');
      const overlay = document.getElementById('overlay')!;
      const run = () => {
        for (let i = 0; i < 20000 && overlay.hidden; i++) {
          const sim = hooks!.getSim()!;
          for (let k = 0; k < 2 && sim.phase !== 'DONE'; k++) sim.step();
          hooks!.afterFrame(2);
          vi.advanceTimersByTime(100);
        }
      };
      for (let d = 1; d <= 3; d++) {
        expect(overlay.textContent).toContain(`Day ${d} 開店計畫`);
        expect(overlay.textContent).toContain('照這份計畫開店');
        vi.advanceTimersByTime(10_000);
        expect(overlay.hidden).toBe(true);
        hooks!.afterFrame(0);
        expect(document.getElementById('btn-auto')!.textContent).toContain('自動營業中');
        run();
        expect(overlay.textContent).toContain(`Day ${d} 結算`);
        if (d < 3) vi.advanceTimersByTime(15_000);
      }
      expect(overlay.textContent).toContain('滿月結算');
      vi.advanceTimersByTime(120_000);
      expect(overlay.textContent).toContain('Day 3 結算'); // 等玩家決定
      click('r-next');
      expect(overlay.textContent).toContain('Day 4 開店計畫');
      // 碰一下就停住倒數，可以慢慢改計畫
      overlay.dispatchEvent(new Event('pointerdown'));
      vi.advanceTimersByTime(60_000);
      expect(overlay.textContent).toContain('Day 4 開店計畫');
      expect(overlay.textContent).toContain('倒數停住了');
      document.body.innerHTML = body;
      new App(content, store, { seed: 'x', dev: false });
      expect(document.getElementById('t-auto')!.getAttribute('aria-pressed')).toBe('true');
    } finally {
      vi.useRealTimers();
    }
  }, 30000);

  it('計畫頁能擴店、打廣告、排三位店員；營業中每位店員各有按鈕，結算說得出投資和廣告', () => {
    const store = new MemoryStore();
    const s = new GameSession(content, store, 'ui-biz');
    s.state.tutorialDone = true;
    s.state.day = 2;
    s.state.cash = 300_000;
    s.goToPlan();
    s.confirmPlan(s.draft);
    s.sim!.runUntilDone(20000, makeBot());
    s.commitDay();
    new App(content, store, { seed: 'x', dev: false });
    click('t-continue');
    click('r-next');
    const text = () => document.getElementById('overlay')!.textContent!;
    const buy = (kind: string, id: string) => document.querySelector<HTMLButtonElement>(`[data-${kind}="${id}"]`)!;
    expect(buy('build', 'HALL').disabled).toBe(true);
    expect(text()).toContain('要先有加座位或雙頭咖啡機');
    buy('build', 'SEATS').click();
    buy('build', 'HALL').click();
    buy('ad', 'FLYER').click();
    for (const j of ['CASHIER', 'GRIND', 'FLOOR']) job(j).click();
    expect(text()).toContain('今天的店員 3 / 3 位');
    expect(text()).toContain('投資（加座位、加大店面、發傳單，現在付）');
    // 取消前一項，靠它才能買的也取消，人數跟著少
    buy('build', 'SEATS').click();
    expect(buy('build', 'HALL').getAttribute('aria-pressed')).toBe('false');
    expect(text()).toContain('今天的店員 2 / 2 位');
    buy('build', 'SEATS').click();
    buy('build', 'HALL').click();
    job('FLOOR').click();
    click('pl-go');
    const sim = hooks!.getSim()!;
    expect(hooks!.getContent()).toBe(sim.content);
    expect(sim.tables).toHaveLength(5);
    hooks!.afterFrame(0);
    expect(document.querySelectorAll('#helpers [data-clerk]')).toHaveLength(3);
    document.querySelector<HTMLButtonElement>('[data-clerk="GRIND"]')!.click();
    sim.step();
    expect(sim.clerks.map((c) => c.paused)).toEqual([false, true, false]);
    playDay();
    expect(text()).toContain('發傳單 第 1 / 3 天');
    expect(text()).toContain('今天投資');
    expect(text()).toContain('店員薪水（收銀、磨豆、外場）');
  }, 20000);

  it('自動營業可以調速度，玩家一接手就回到正常速度', () => {
    new App(content, new MemoryStore(), { seed: 'ui-speed', dev: false });
    click('t-new');
    click('pl-go');
    const sim = hooks!.getSim()!;
    sim.enqueue({ type: 'SKIP_TUTORIAL' });
    const speed = document.getElementById('btn-speed')!;
    hooks!.afterFrame(0);
    expect(speed.hidden).toBe(true);
    click('btn-auto');
    click('btn-speed');
    expect([hooks!.clock.speed, speed.textContent]).toEqual([2, '速度 2×']);
    click('btn-speed');
    expect(hooks!.clock.speed).toBe(4);
    hooks!.onCommand({ type: 'MOVE', cell: { x: 7, y: 2 } });
    expect(hooks!.clock.speed).toBe(1);
    expect(speed.hidden).toBe(true);
  });

  it('自動營業中點畫面就換玩家接手，停手後接回；按一下可以關掉', () => {
    new App(content, new MemoryStore(), { seed: 'ui-take', dev: false });
    click('t-new');
    click('pl-go');
    const sim = hooks!.getSim()!;
    click('btn-auto');
    const btn = document.getElementById('btn-auto')!;
    const frames = (n: number) => {
      for (let i = 0; i < n; i++) {
        sim.step();
        hooks!.afterFrame(1);
      }
    };
    frames(200);
    hooks!.onCommand({ type: 'MOVE', cell: { x: 7, y: 2 } });
    frames(1);
    expect(btn.textContent).toContain('你接手中');
    frames(240);
    expect(btn.textContent).toContain('自動營業中');
    click('btn-auto');
    expect(btn.textContent).toContain('自動營業：關');
    frames(200);
    expect(sim.player.tasks).toHaveLength(0);
  });
});
