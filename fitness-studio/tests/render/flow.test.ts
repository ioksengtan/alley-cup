import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { GameSession } from '../../src/core/session';
import { MemoryStore } from '../../src/persistence/save_store';
import { App } from '../../src/ui/app';
import { GEAR_MOVES } from '../../src/domain/gear';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
it('從標題一路玩到第二天：真的按按鈕', async () => {
  (globalThis as { __PHASER_TYPE__?: number }).__PHASER_TYPE__ = 1;
  document.body.innerHTML = readFileSync('index.html', 'utf8').split('<body>')[1]!.split('<script')[0]!;
  Element.prototype.scrollTo ??= (() => undefined) as never;
  const errors: unknown[] = [];
  window.addEventListener('error', (e) => errors.push(e.error ?? e.message));
  const store = new MemoryStore();
  const app = new App(store, 'flow') as unknown as { session: GameSession; mode: string; clock: { speed: number } };
  const click = (act: string) => { const el = document.querySelector<HTMLElement>(`[data-act="${act}"]`); expect(el, act).not.toBeNull(); el!.click(); };
  const text = () => document.body.textContent ?? '';
  // 還沒開店也能進器材檢視；每個按鈕都按得動，不寫存檔
  const saved = JSON.stringify([...(store as unknown as { map: Map<string, string> }).map]);
  click('demo'); expect(app.mode).toBe('demo'); await wait(700);
  for (const m of GEAR_MOVES) { click(`demo-go:${m.id}`); expect(document.getElementById('status')!.textContent).toContain(`${m.gear}・${m.name}`); await wait(40); }
  click('demo-next'); expect(document.getElementById('status')!.textContent).toContain('滾筒'); click('demo-prev'); expect(document.getElementById('status')!.textContent).toContain('腳踏車');
  click('demo-slow'); expect(text()).toContain('慢動作：開'); click('demo-pause'); expect(text()).toContain('繼續播'); click('view'); expect(document.getElementById('view')!.textContent).toBe('拉近'); click('view');
  click('demo-exit'); expect(app.mode).toBe('title');
  expect(JSON.stringify([...(store as unknown as { map: Map<string, string> }).map])).toBe(saved);
  click('new'); expect(text()).toContain('你接手了 15 位會員');
  click('close'); expect(document.getElementById('modal')!.hidden).toBe(true);
  const before = app.session.state.plan.schedule.OWNER![2];
  click('slot:OWNER:2'); // 已排 8 格，休息那格開不了新的
  expect(app.session.state.plan.schedule.OWNER![2]).toBe(before);
  click('slot:OWNER:0'); expect(app.session.state.plan.schedule.OWNER![0]).toBe('GROUP');
  click('suggest'); click('tab:members'); expect(text()).toContain('常來'); expect(text()).toContain('計畫：腿、'); click('plans-open'); expect(text()).toContain('先練最重的大肌群'); click('plans-open');
  click('tab:biz'); for (const x of ['$1,700', '$15,500', '$29,000', '$40,500']) expect(text()).toContain(x);
  click('price:PT1:up'); expect(app.session.state.plan.prices.ptCards).toEqual([1600, 1450, 1350]); click('price:PT1:down'); click('price:PT0:up'); expect(app.session.state.plan.prices.PT).toBe(1750); click('price:PT0:down');
  click('price:disc:up'); expect(text()).toContain('8.5 折'); click('price:disc:down');
  click('ad'); expect(app.session.state.plan.ad).toBe(true);
  click('pay:BASE'); click('hire:MIMI'); expect(app.session.state.coaches).toMatchObject([{ id: 'MIMI', pay: 'BASE' }]);
  click('setpay:MIMI:COMMISSION'); expect(text()).toContain('要維持 7 天'); click('close');
  // 經營頁看得到兩座架子的開店投入；再請一位教練，課表變三欄
  app.session.state.cash += 200000; click('tab:biz');
  expect(text()).toContain('開店投入'); expect(text()).toContain('$566,100'); click('setup-open'); expect(text()).toContain('$120,000'); click('setup-open'); expect(text()).not.toContain('$120,000'); expect(document.querySelector('[data-act="ask-rack"]')).toBeNull();
  click('pay:COMMISSION'); click('hire:AGANG'); expect(app.session.state.coaches.length).toBe(2); expect(document.querySelector('[data-act="hire:XIAOTIAN"]')).toBeNull();
  click('tab:schedule'); expect(document.querySelectorAll('[data-act^="slot:"]').length).toBe(30); click('suggest'); click('tab:biz');
  click('export'); expect((document.getElementById('export-box') as HTMLTextAreaElement).value).toContain('upstairs-class');
  click('import'); (document.getElementById('import-box') as HTMLTextAreaElement).value = 'x'; click('do-import'); expect(text()).toContain('沒有讀取');
  click('open'); expect(app.mode).toBe('live');
  await wait(1500);
  expect(document.querySelector('#game canvas')).not.toBeNull();
  click('speed:8'); expect(app.clock.speed).toBe(8); click('speed:4'); click('pause'); expect(text()).toContain('暫停中'); click('mute'); click('help'); click('close'); expect(text()).toContain('暫停中'); click('resume');
  const sim = app.session.sim!;
  for (let i = 0; i < 1500; i++) sim.step();
  await wait(300);
  expect(document.getElementById('now-row')).not.toBeNull();
  // 營業中也能進去看，那天會停在原地，離開後接著玩
  click('pause'); const tick = sim.tick; click('demo'); expect(app.mode).toBe('demo'); await wait(400); click('demo-go:BIKE'); await wait(200);
  click('demo-exit'); expect(app.mode).toBe('live'); expect(text()).toContain('暫停中'); await wait(200); expect(sim.tick).toBe(tick); click('resume'); await wait(300); expect(sim.tick).toBeGreaterThan(tick);
  while (sim.phase !== 'DONE') sim.step();
  await wait(300);
  expect(app.mode).toBe('report'); expect(text()).toContain('可動用');
  click('plan'); expect(app.mode).toBe('plan'); expect(text()).toContain('第 2 天');
  // 自動連續：結算倒數後自己開下一天
  click('tab:biz'); click('auto'); click('open'); await wait(300);
  const s2 = app.session.sim!; while (s2.phase !== 'DONE') s2.step(); await wait(300);
  expect(text()).toContain('秒後照原本的課表開店');
  await wait(10800); expect(app.mode).toBe('live'); expect(app.session.state.day).toBe(3);
  // 重新整理後讀得回來
  const again = new App(store, 'other') as unknown as { session: GameSession };
  expect(again.session.state.day).toBe(3); expect(text()).toContain('繼續第 3 天');
  expect(errors).toEqual([]);
}, 60000);
