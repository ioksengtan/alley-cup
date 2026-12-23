// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorldHooks } from '../../src/presentation/world_scene';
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
    for (let d = 2; d <= 3; d++) {
      click('r-next');
      expect(document.getElementById('overlay')!.textContent).toContain(`Day ${d} 開店計畫`);
      // 改拿鐵價格
      click('pl-pinc');
      click('pl-go');
      playDay();
      expect(document.getElementById('overlay')!.textContent).toContain(`Day ${d} 結算`);
    }
    expect(document.getElementById('overlay')!.textContent).toContain('三天原型跑完了');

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
