import { describe, expect, it } from 'vitest';
import { DaySim } from '../../src/core/simulation';
import { loadContent, ContentError } from '../../src/domain/content';
import recipes from '../../content/recipes.json';
import stock from '../../content/stock.json';
import stations from '../../content/stations.json';
import customers from '../../content/customers.json';
import economy from '../../content/economy.json';
import map from '../../content/map_initial.json';
import staff from '../../content/staff.json';
import { cand, content, openingState, runUntil } from '../helpers/fixtures';

function sim1(cands = [cand('A')]) {
  const { state, plan } = openingState('input');
  const sim = new DaySim(content, state, plan);
  sim.candidates = cands;
  return sim;
}

describe('P0-10 輸入可靠性', () => {
  it('收銀連點 5 次只接一張單；待辦最多 3 件', () => {
    const sim = sim1();
    runUntil(sim, (s) => s.queue.length > 0);
    for (let i = 0; i < 5; i++) sim.enqueue({ type: 'INTERACT', target: 'CASHIER' });
    sim.step();
    expect(sim.player.tasks.length).toBe(3);
    expect(sim.drainFeedback().some((f) => f.text.includes('待辦已滿'))).toBe(true);
    runUntil(sim, (s) => s.player.tasks.length === 0 && !s.player.action, 600);
    expect(sim.orders).toHaveLength(1);
    expect(sim.events.filter((e) => e.type === 'command_rejected' && e.reason === 'no_customer').length).toBe(2);
  });

  it('沒有單時把濃縮放出餐台會被拒絕，手上東西不會消失', () => {
    const sim = sim1([]);
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    sim.enqueue({ type: 'INTERACT', target: 'ESPRESSO' });
    runUntil(sim, (s) => s.stations.ESPRESSO.phase === 'READY', 800);
    sim.enqueue({ type: 'INTERACT', target: 'ESPRESSO' });
    sim.enqueue({ type: 'INTERACT', target: 'SERVE' });
    runUntil(sim, (s) => s.player.tasks.length === 0 && !s.player.action, 800);
    expect(sim.held?.kind).toBe('ESPRESSO');
    expect(sim.events.some((e) => e.type === 'command_rejected' && e.reason === 'no_order')).toBe(true);
  });

  it('義式機沒放粉不能啟動；機台忙時拿著東西會提示', () => {
    const sim = sim1([]);
    sim.enqueue({ type: 'INTERACT', target: 'ESPRESSO' });
    runUntil(sim, (s) => s.player.tasks.length === 0, 400);
    expect(sim.events.some((e) => e.type === 'command_rejected' && e.reason === 'need_grounds')).toBe(true);
    expect(sim.stations.ESPRESSO.phase).toBe('EMPTY');
  });

  it('連續指令：連點磨豆機兩次再點義式機：自己磨、等好、拿粉、放進義式機', () => {
    const sim = sim1([]);
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    sim.enqueue({ type: 'INTERACT', target: 'ESPRESSO' });
    sim.step();
    expect(sim.player.tasks.length).toBe(3);
    runUntil(sim, (s) => s.player.tasks.length === 0 && !s.player.action, 400);
    expect(sim.held).toBeFalsy();
    expect(sim.stations.ESPRESSO.phase).toBe('PROCESSING');
    // 萃取中再點：空手就站著等，好了自動拿起來
    sim.enqueue({ type: 'INTERACT', target: 'ESPRESSO' });
    runUntil(sim, (s) => s.player.tasks.length === 0 && !s.player.action, 400);
    expect(sim.held?.kind).toBe('ESPRESSO');
    expect(sim.events.some((e) => e.type === 'command_rejected')).toBe(false);
  });

  it('點地板走路途中點站點，會直接改去站點，不必先走完', () => {
    const sim = sim1([]);
    sim.enqueue({ type: 'MOVE', cell: { x: 4, y: 9 } });
    for (let i = 0; i < 8; i++) sim.step();
    sim.enqueue({ type: 'INTERACT', target: 'GRINDER' });
    runUntil(sim, (s) => s.held?.kind === 'GROUNDS', 400);
    expect(sim.player.cell.y).toBeLessThan(6);
  });

  it('走到牆上會被拒絕；不會穿過機台', () => {
    const sim = sim1([]);
    sim.enqueue({ type: 'MOVE', cell: { x: 0, y: 0 } });
    sim.step();
    expect(sim.events.some((e) => e.type === 'command_rejected' && e.reason === 'no_path')).toBe(true);
    // 方向鍵往上撞磨豆機那排：停在原地
    const sim2 = sim1([]);
    sim2.player.cell = { x: 1, y: 2 };
    sim2.enqueue({ type: 'STEP', dir: { x: 0, y: -1 } });
    for (let i = 0; i < 20; i++) sim2.step();
    expect(sim2.player.cell).toEqual({ x: 1, y: 2 });
  });

  it('髒杯不能直接丟掉', () => {
    const sim = sim1([]);
    sim.tableDirty.TABLE_1 = true;
    sim.enqueue({ type: 'INTERACT', target: 'TABLE_1' });
    runUntil(sim, (s) => s.held?.kind === 'DIRTY_CUP', 400);
    sim.enqueue({ type: 'DISCARD' });
    sim.step();
    expect(sim.held?.kind).toBe('DIRTY_CUP');
  });
});

describe('資料檔驗證', () => {
  const raw = () => ({
    recipes: structuredClone(recipes) as unknown,
    stock: structuredClone(stock) as unknown,
    stations: structuredClone(stations) as unknown,
    customers: structuredClone(customers) as unknown,
    economy: structuredClone(economy) as unknown,
    map: structuredClone(map) as unknown,
    staff: structuredClone(staff) as unknown,
  });
  it('正常資料可以載入', () => {
    expect(() => loadContent(raw())).not.toThrow();
  });
  it('配置校驗：封住服務格或入口會被拒絕並說明原因（GDD 8.2）', () => {
    const r = raw();
    const rows = (r.map as { rows: string[] }).rows;
    rows[2] = '####.....#'; // 封住磨豆、義式、奶泡前面那排
    expect(() => loadContent(r)).toThrow(/走不到/);
    const r2 = raw();
    (r2.map as { rows: string[] }).rows[9] = '##########';
    expect(() => loadContent(r2)).toThrow(/顧客從入口走不到/);
  });
  it('錯誤會指出檔名與欄位', () => {
    const r = raw();
    (r.recipes as { basePrice: number }[])[0]!.basePrice = -5;
    expect(() => loadContent(r)).toThrow(ContentError);
    expect(() => loadContent(r)).toThrow(/recipes\.json.*DR01\.basePrice/);
    const r2 = raw();
    (r2.recipes as { ingredients?: { stockId: string }[] }[])[1]!.ingredients![1]!.stockId = 'OAT';
    expect(() => loadContent(r2)).toThrow(/未知原料 OAT/);
  });
});
