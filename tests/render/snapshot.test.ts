import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GameClock } from '../../src/core/game_clock';
import { DaySim, type Command } from '../../src/core/simulation';
import { makeBot } from '../../src/dev/bot';
import { createGame, type WorldHooks } from '../../src/presentation/world_scene';
import { suggestNext } from '../../src/domain/hints';
import { content, openingState } from '../helpers/fixtures';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Phaser 畫面（node-canvas）', () => {
  it('可以啟動場景、跑營業並輸出截圖', async () => {
    const { state, plan } = openingState('render');
    state.tutorialDone = false;
    const sim = new DaySim(content, state, plan, { tutorial: true });
    const parent = document.createElement('div');
    Object.defineProperty(parent, 'clientWidth', { value: 390 });
    Object.defineProperty(parent, 'clientHeight', { value: 480 });
    document.body.appendChild(parent);
    const errors: unknown[] = [];
    window.addEventListener('error', (e) => errors.push(e.error ?? e.message));
    const cmds: Command[] = [];
    const clock = new GameClock();
    const hooks: WorldHooks = {
      content,
      clock,
      getSim: () => sim,
      getView: () => (process.env.VIEW === 'top' ? 'top' : 'iso'),
      highlight: () => (sim.tutorial.active ? suggestNext(sim).station : null),
      onCommand: (c) => cmds.push(c),
      afterFrame: () => undefined,
    };
    (globalThis as { __PHASER_TYPE__?: number }).__PHASER_TYPE__ = 1; // Phaser.CANVAS
    const game = createGame(parent, hooks);
    (game.config as unknown as { renderType: number }).renderType;
    await wait(1500);
    const bot = makeBot();
    const out = 'tests/render/out';
    mkdirSync(out, { recursive: true });
    const shots = [30, 400, 2600, 3400];
    let n = 0;
    for (let i = 0; i <= 3400; i++) {
      bot(sim);
      sim.step();
      if (shots.includes(i)) {
        n++;
        await wait(120);
        const url = game.canvas.toDataURL('image/png');
        writeFileSync(`${out}/frame-${i}.png`, Buffer.from(url.split(',')[1]!, 'base64'));
      }
    }
    expect(errors).toEqual([]);
    expect(n).toBe(4);
    // 點擊對位：點每個站點的畫面中心都會對到該站點（兩種視角）
    const scene = game.scene.getScene('world') as unknown as {
      resolveTap: (s: DaySim, x: number, y: number) => Command | null;
      stationCenter: (id: string) => { x: number; y: number };
    };
    const fresh = new DaySim(content, state, plan);
    for (const id of Object.keys(content.map.stations)) {
      const c = scene.stationCenter(id);
      expect(scene.resolveTap(fresh, c.x, c.y), `${process.env.VIEW ?? 'iso'} ${id}`).toEqual({ type: 'INTERACT', target: id });
    }
    game.destroy(true);
  });
});
