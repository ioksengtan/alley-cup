import { Autopilot, RESUME_SEC } from '../core/autopilot';
import { GameClock, TICKS_PER_SEC } from '../core/game_clock';
import { GameSession } from '../core/session';
import { DaySim as DaySimClass, HOLD_NAME, type Command, type DaySim } from '../core/simulation';
import type { Content } from '../domain/content';
import { acceptanceProbability } from '../domain/customers';
import { applyRestockChoice, autoPlan, checkPlan, clampPrice, forecast, priceBounds, purchaseCost, RESTOCK_IDS, STOCK_IDS, suggestPurchase, wageOf } from '../domain/daily_plan';
import { suggestNext } from '../domain/hints';
import { qtyValidOn } from '../domain/inventory';
import { reportStats } from '../domain/report';
import type { ClerkJob, DayPlan, DayReport, HoldKind, StationId, StockId } from '../domain/types';
import { clearSave, exportSave, readSave } from '../persistence/game_save';
import type { SaveStore } from '../persistence/save_store';
import { DEFAULT_VIEW, type ViewMode } from '../presentation/projection';
import { createGame } from '../presentation/world_scene';
import { Sfx } from './sfx';
import { VERSION_LABEL } from '../version';

const SOUND_KEY = 'alley-cup.sound';
const AUTO_KEY = 'alley-cup.auto';
/** 自動營業時，結算頁和計畫頁停留幾秒；碰一下畫面就停住。 */
const AUTO_REPORT_SEC = 15;
const AUTO_PLAN_SEC = 10;
/** 原型的最後一天：自動營業跑到這天結算會停下來等玩家決定。 */
const LAST_DAY = 3;

const VIEW_KEY = 'alley-cup.view';
const VIEW_NAME: Record<ViewMode, string> = { iso: '斜俯視', top: '正俯視' };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string | number) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const money = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('zh-TW')}`;
const stars = (n: number) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));
const mmss = (sec: number) => {
  const s = Math.ceil(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const DIRS: Record<string, { x: number; y: number }> = {
  ArrowUp: { x: 0, y: -1 },
  KeyW: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  KeyS: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  KeyA: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  KeyD: { x: 1, y: 0 },
};

const TASK_NAME: Record<StationId, string> = {
  GRINDER: '磨豆',
  ESPRESSO: '義式',
  MILK: '奶泡',
  WASH: '洗杯',
  SERVE: '出餐',
  CASHIER: '收銀',
  STORAGE: '倉庫',
  SHELF_A: '牛奶架',
  SHELF_B: '餅乾架',
  TABLE_1: '桌1',
  TABLE_2: '桌2',
  HOLD: '置物檯',
};
const JOBS: ClerkJob[] = ['CASHIER', 'CLEAN', 'RESTOCK', 'GRIND', 'STEAM'];

export class App {
  private session: GameSession;
  private clock = new GameClock();
  private overlay = $('overlay');
  private heldDir: string | null = null;
  private lastHud = 0;
  private reportShown = false;
  private dev: boolean;
  private notice: string | null;
  private view: ViewMode;
  private sfx = new Sfx();
  private eventCursor = 0;
  private lastPace = '';
  private helpersKey = '';
  private autopilot = new Autopilot();
  private countdown: ReturnType<typeof setInterval> | null = null;
  private wakeLock: { release(): Promise<void> } | null = null;

  constructor(
    private readonly content: Content,
    private readonly store: SaveStore,
    opts: { seed: string; dev: boolean },
  ) {
    this.dev = opts.dev;
    const urlView = new URLSearchParams(globalThis.location?.search ?? '').get('view');
    let saved: string | null = null;
    try {
      saved = store.get(VIEW_KEY);
    } catch {
      saved = null;
    }
    const pick = urlView ?? saved;
    this.view = pick === 'top' || pick === 'iso' ? pick : DEFAULT_VIEW;
    try {
      this.sfx.muted = store.get(SOUND_KEY) === 'off';
    } catch {
      /* 預設開聲音 */
    }
    try {
      this.autopilot.on = store.get(AUTO_KEY) === 'on';
    } catch {
      /* 預設關 */
    }
    const res = GameSession.resume(content, store, opts.seed);
    this.session = res.session;
    this.notice = res.note;
    createGame($('game'), {
      content,
      clock: this.clock,
      getSim: () => (this.session.stage === 'SERVICE' ? this.session.sim : null),
      getView: () => this.view,
      highlight: () => this.highlight(),
      onCommand: (cmd) => this.command(cmd),
      afterFrame: () => this.afterFrame(),
    });
    this.bindControls();
    if (this.session.stage === 'SERVICE') this.enterService(true);
    else this.showTitle(res.resumed);
  }

  private get sim(): DaySim | null {
    return this.session.stage === 'SERVICE' ? this.session.sim : null;
  }

  private command(cmd: Command): void {
    const sim = this.sim;
    if (!sim || this.clock.isPaused) return;
    // 叫店員停手、跳過教學不算接手
    if (cmd.type !== 'CLERK_PAUSE' && cmd.type !== 'SKIP_TUTORIAL') this.autopilot.takeOver(sim);
    sim.enqueue(cmd);
  }

  private highlight(): StationId | null {
    const sim = this.sim;
    if (!sim || !sim.tutorial.active) return null;
    return suggestNext(sim).station;
  }

  // ───────── 控制 ─────────

  private soundToggleHtml(prefix: string): string {
    return `<button id="${prefix}-sound" aria-pressed="${!this.sfx.muted}">${this.sfx.muted ? '音效：關（點一下打開）' : '音效：開（點一下關掉）'}</button>`;
  }

  private bindSoundToggle(prefix: string): void {
    const b = document.getElementById(`${prefix}-sound`);
    if (!b) return;
    b.onclick = () => {
      this.sfx.muted = !this.sfx.muted;
      try {
        this.store.set(SOUND_KEY, this.sfx.muted ? 'off' : 'on');
      } catch {
        /* 偏好存不了就只在這次有效 */
      }
      b.outerHTML = this.soundToggleHtml(prefix);
      this.bindSoundToggle(prefix);
      this.sfx.unlock();
      this.sfx.play('ready');
    };
  }

  // ───────── 自動營業 ─────────

  private setAuto(on: boolean): void {
    this.autopilot.on = on;
    this.autopilot.reset();
    try {
      this.store.set(AUTO_KEY, on ? 'on' : 'off');
    } catch {
      /* 偏好存不了就只在這次有效 */
    }
    this.renderAuto();
    void this.keepAwake();
  }

  private renderAuto(): void {
    const b = $('btn-auto');
    const { on } = this.autopilot;
    const sim = this.sim;
    const left = sim ? Math.ceil(this.autopilot.resumeIn(sim)) : 0;
    const html = !on ? '自動營業：關' : left > 0 ? `你接手中<small>停手 ${left} 秒後接回</small>` : '自動營業中<small>點畫面就換你做</small>';
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? '自動營業開著，按一下關掉' : '打開自動營業');
    b.classList.toggle('manual', on && left > 0);
    if (b.innerHTML !== html) b.innerHTML = html;
  }

  /** 自動營業時請瀏覽器別讓螢幕自動變暗；不支援或被拒絕就照平常。 */
  private async keepAwake(): Promise<void> {
    try {
      const want = this.autopilot.on && this.session.stage !== 'PLAN' && !document.hidden;
      if (!want) {
        await this.wakeLock?.release();
        this.wakeLock = null;
        return;
      }
      const api = (navigator as { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
      if (api) this.wakeLock = await api.request('screen');
    } catch {
      this.wakeLock = null;
    }
  }

  private autoToggleHtml(prefix: string): string {
    return `<button id="${prefix}-auto" aria-pressed="${this.autopilot.on}">${this.autopilot.on ? '自動營業：開（點一下關掉）' : '自動營業：關（點一下打開）'}</button>`;
  }

  private bindAutoToggle(prefix: string): void {
    const b = document.getElementById(`${prefix}-auto`);
    if (!b) return;
    b.onclick = () => {
      this.setAuto(!this.autopilot.on);
      b.outerHTML = this.autoToggleHtml(prefix);
      this.bindAutoToggle(prefix);
    };
  }

  /** 結算頁、計畫頁的倒數；碰畫面、按鍵或切到背景都會停住。 */
  private startCountdown(sec: number, what: string, go: () => void): void {
    this.stopCountdown();
    const box = document.createElement('div');
    box.className = 'note wide';
    box.id = 'auto-count';
    this.overlay.querySelector('.sheet h2')?.after(box);
    let left = sec;
    const draw = () => (box.innerHTML = `<div class="count"><span>自動營業：${left} 秒後${what}</span><button id="auto-stop">先停住</button></div>`);
    draw();
    this.countdown = setInterval(() => {
      if (document.hidden) return;
      left--;
      if (left > 0) return void draw();
      this.stopCountdown();
      go();
    }, 1000);
  }

  private stopCountdown(note?: string): void {
    if (this.countdown === null) return;
    clearInterval(this.countdown);
    this.countdown = null;
    const box = document.getElementById('auto-count');
    if (box && note) box.textContent = note;
  }

  private bindControls(): void {
    $('btn-auto').addEventListener('click', () => this.setAuto(!this.autopilot.on));
    const hold = () => this.stopCountdown('自動倒數停住了，看完再按下面的按鈕繼續。');
    // 用 capture：先停住目前的倒數，再讓按鈕打開下一頁（下一頁會重新倒數）
    this.overlay.addEventListener('pointerdown', hold, true);
    this.overlay.addEventListener('click', hold, true);
    window.addEventListener('keydown', hold);
    // iOS 要在使用者手勢裡才能啟用網頁音訊
    for (const ev of ['pointerdown', 'keydown', 'touchend']) window.addEventListener(ev, () => this.sfx.unlock(), { passive: true });
    $('btn-pause').addEventListener('click', () => this.pause());
    $('btn-act').addEventListener('click', () => this.command({ type: 'INTERACT_HERE' }));
    $('btn-serve').addEventListener('click', () => this.command({ type: 'INTERACT', target: 'SERVE' }));
    $('btn-discard').addEventListener('click', () => this.command({ type: 'DISCARD' }));
    $('btn-cancel').addEventListener('click', () => this.command({ type: 'CANCEL_TASKS' }));
    window.addEventListener('keydown', (e) => {
      if (!this.sim) return;
      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        if (this.clock.isPaused) this.resume();
        else this.pause();
        return;
      }
      if (this.clock.isPaused) return;
      const dir = DIRS[e.code];
      if (dir) {
        e.preventDefault();
        if (!e.repeat) this.command({ type: 'STEP', dir });
        this.heldDir = e.code;
        return;
      }
      if (e.code === 'Space' || e.code === 'KeyE' || e.code === 'Enter') {
        e.preventDefault();
        if (!e.repeat) this.command({ type: 'INTERACT_HERE' });
      } else if (e.code === 'KeyF') this.command({ type: 'INTERACT', target: 'SERVE' });
      else if (e.code === 'KeyQ') this.command({ type: 'DISCARD' });
      else if (e.code === 'KeyX') this.command({ type: 'CANCEL_TASKS' });
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === this.heldDir) this.heldDir = null;
    });
    // 切到背景或失焦就暫停
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.pause();
      else void this.keepAwake();
    });
    window.addEventListener('blur', () => this.pause());
  }

  private pause(): void {
    const sim = this.sim;
    if (!sim || sim.phase === 'DONE' || this.clock.isPaused) return;
    this.clock.pause();
    this.heldDir = null;
    this.overlay.className = 'dim';
    this.overlay.hidden = false;
    this.overlay.innerHTML = `
      <div class="sheet" role="dialog" aria-label="暫停">
        <h2>暫停中</h2>
        <p class="muted">時間、客人耐心和機台都停住了。</p>
        <div class="cta">
          <button class="primary" id="p-resume">繼續</button>
          ${this.autoToggleHtml('p')}
          ${this.viewToggleHtml('p')}
          ${this.soundToggleHtml('p')}
          <button id="p-help">操作說明</button>
          <button id="p-restart">重開今天</button>
          <button id="p-menu">回主選單</button>
        </div>
        <div id="p-extra"></div>
      </div>`;
    $('p-resume').onclick = () => this.resume();
    this.bindViewToggle('p');
    this.bindSoundToggle('p');
    this.bindAutoToggle('p');
    $('p-menu').onclick = () => {
      $('p-extra').innerHTML = `<div class="card"><p>今天還沒結算，回主選單後再繼續會從今天開店前重來。</p><div class="cta" style="margin-top:10px"><button id="p-menu-yes" class="primary">回主選單</button></div></div>`;
      $('p-menu-yes').onclick = () => {
        this.clock.resume();
        this.session.replayLatest();
        this.showTitle(true);
      };
    };
    $('p-help').onclick = () => ($('p-extra').innerHTML = helpHtml());
    $('p-restart').onclick = () => {
      $('p-extra').innerHTML = `<div class="card"><p>今天的營業會作廢，回到今天開店前的計畫頁（進貨會退回重選）。</p><div class="cta" style="margin-top:10px"><button id="p-restart-yes" class="primary">確定重開</button></div></div>`;
      $('p-restart-yes').onclick = () => {
        this.clock.resume();
        this.session.replayLatest();
        this.showPlan();
      };
    };
  }

  private viewToggleHtml(prefix: string): string {
    return `<div><p class="muted" style="margin-bottom:4px">視角（同一間店，只換畫法）</p><div class="seg" role="group" aria-label="視角">
      ${(['iso', 'top'] as ViewMode[]).map((v) => `<button id="${prefix}-view-${v}" aria-pressed="${this.view === v}">${VIEW_NAME[v]}${v === DEFAULT_VIEW ? '（規格首選）' : '（備案）'}</button>`).join('')}
    </div></div>`;
  }

  private bindViewToggle(prefix: string): void {
    for (const v of ['iso', 'top'] as ViewMode[]) {
      const b = document.getElementById(`${prefix}-view-${v}`);
      if (!b) continue;
      b.onclick = () => {
        this.setView(v);
        for (const w of ['iso', 'top'] as ViewMode[]) document.getElementById(`${prefix}-view-${w}`)?.setAttribute('aria-pressed', String(w === v));
      };
    }
  }

  private setView(v: ViewMode): void {
    this.view = v;
    try {
      this.store.set(VIEW_KEY, v);
    } catch {
      /* 偏好存不了就只在這次有效 */
    }
  }

  get currentView(): ViewMode {
    return this.view;
  }

  private resume(): void {
    if (!this.sim) return;
    this.overlay.hidden = true;
    this.overlay.innerHTML = '';
    this.clock.resume();
  }

  // ───────── 每幀 ─────────

  private afterFrame(): void {
    const sim = this.sim;
    if (!sim) return;
    // 方向鍵按住：走到下一格就再走一步
    if (this.heldDir && !this.clock.isPaused) {
      const p = sim.player;
      const dir = DIRS[this.heldDir];
      if (dir && !p.action && p.path.length === 0) sim.enqueue({ type: 'STEP', dir });
    }
    if (!this.clock.isPaused) {
      const cmd = this.autopilot.update(sim);
      if (cmd) sim.enqueue(cmd);
    }
    for (const f of sim.drainFeedback()) this.toast(f.text, f.kind);
    this.playEvents(sim);
    if (sim.phase === 'DONE' && !this.reportShown) {
      this.reportShown = true;
      const report = this.session.commitDay();
      this.showReport(report);
      this.autoAfterReport(report);
      return;
    }
    const now = performance.now();
    if (now - this.lastHud > 100) {
      this.lastHud = now;
      this.renderHud(sim);
    }
  }

  /** 把新的領域事件轉成暫代音效與尖峰提示。 */
  private playEvents(sim: DaySim): void {
    const evs = sim.events;
    if (this.eventCursor > evs.length) this.eventCursor = 0;
    for (; this.eventCursor < evs.length; this.eventCursor++) {
      const e = evs[this.eventCursor]!;
      if (e.type === 'station_ready') this.sfx.play('ready');
      else if (e.type === 'order_delivered' || e.type === 'retail_sold') this.sfx.play('serve');
      else if (e.type === 'station_waste' || e.type === 'order_abandoned' || (e.type === 'customer_lost' && e.reason !== 'price_rejected')) this.sfx.play('bad');
    }
    const pace = sim.pace;
    if (sim.phase === 'SERVICE' && pace.id !== this.lastPace) {
      if (this.lastPace && pace.id === 'RUSH') {
        this.toast('尖峰時段！客人會變多', 'warn');
        this.sfx.play('rush');
      } else if (this.lastPace && pace.id === 'WIND_DOWN') {
        this.toast('尖峰過了，客人慢慢變少', 'info');
      }
      this.lastPace = pace.id;
    }
  }

  private toast(text: string, kind: string): void {
    const box = $('toasts');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = text;
    box.appendChild(el);
    while (box.children.length > 3) box.firstElementChild?.remove();
    setTimeout(() => el.remove(), 2400);
  }

  private renderHud(sim: DaySim): void {
    $('st-day').textContent = `Day ${sim.day}`;
    const t = $('st-time');
    const phaseLabel: Record<string, string> = { TUTORIAL: '教學', OPENING: '準備', CLOSE: '收尾' };
    t.textContent = phaseLabel[sim.phase]
      ? `${phaseLabel[sim.phase]} ${sim.phase === 'TUTORIAL' ? '' : mmss(sim.secondsLeft)}`.trim()
      : `${mmss(sim.secondsLeft)} ${sim.pace.name}`;
    t.classList.toggle('urgent', (sim.phase === 'SERVICE' && (sim.secondsLeft <= 30 || sim.pace.id === 'RUSH')) || sim.phase === 'CLOSE');
    $('st-money').textContent = `眼前 ${money(sim.liveRevenue)}`;
    $('st-money').title = '眼前這段時間的收入，打烊時換算成全天';
    $('st-rep').title = '口碑';
    $('st-rep').textContent = `★${sim.opening.reputation.toFixed(1)}`;

    const stock: [string, number, number][] = [
      ['豆', sim.stock('BEAN'), 3],
      ['鮮奶', sim.stock('FRESH_MILK'), 2],
      ['外帶杯', sim.stock('TAKEOUT_CUP'), 3],
      ['乾淨杯', sim.cleanCups, 1],
    ];
    $('st-stock').innerHTML =
      stock.map(([n, v, low]) => `<span class="stock${v <= low ? ' low' : ''}">${n} <b>${v}</b></span>`).join('') +
      `<span>完成 <b>${sim.completedCount}</b></span>`;

    // 訂單帶
    const orders = sim.orders
      .filter((o) => o.status === 'ACCEPTED' || o.status === 'READY')
      .map((o) => ({ o, c: sim.customer(o.customerId) }))
      .sort((a, b) => (a.c?.patienceLeft ?? 0) - (b.c?.patienceLeft ?? 0));
    const cards = orders.map(({ o, c }) => {
      const ratio = c && c.patienceMax ? c.patienceLeft / c.patienceMax : 1;
      const cup = o.cupSlot !== null ? sim.cups[o.cupSlot] : null;
      const need =
        o.status === 'READY'
          ? '好了，等取餐'
          : o.product === 'DR01'
            ? cup?.hasEspresso ? '加水中' : '需：濃縮'
            : `需：${cup?.hasEspresso ? '' : '濃縮'}${!cup?.hasEspresso && !cup?.hasMilk ? '+' : ''}${cup?.hasMilk ? '' : '奶泡'}`;
      const cls = o.status === 'READY' ? 'ready' : ratio <= 0.15 ? 'bad' : ratio <= 0.35 ? 'warn' : '';
      const sec = c ? Math.ceil(c.patienceLeft / TICKS_PER_SEC) : 0;
      const frozen = c?.tutorial || !sim.patienceRunning;
      return `<div class="order ${cls}" role="listitem" aria-label="訂單 ${o.seq} ${this.content.recipes[o.product].name}">
        <div class="top"><span>#${o.seq} ${esc(this.content.recipes[o.product].name)}</span><span>${frozen ? '—' : `${sec}s`}</span></div>
        <div class="bar"><i style="width:${Math.round(ratio * 100)}%"></i></div>
        <div class="sub"><span>${o.service === 'DINE_IN' ? '內用' : '外帶'}</span><span>${need}</span></div>
      </div>`;
    });
    const queueN = sim.queue.length;
    if (queueN > 0) {
      const front = sim.customer(sim.queue[0]!);
      const what = front ? this.content.recipes[front.product].name : '';
      cards.push(`<div class="order queue" role="listitem"><div class="top"><span>排隊 ${queueN}</span></div><div class="sub"><span>下一位：${esc(what)}</span></div></div>`);
    }
    if (!cards.length) cards.push(`<div class="order empty">${sim.phase === 'OPENING' ? '準備開店…可以先去磨豆' : '目前沒有訂單'}</div>`);
    $('orders').setAttribute('role', 'list');
    $('orders').innerHTML = cards.join('');

    // 手上與待辦
    const held = sim.held;
    const heldName = held
      ? held.kind === 'GOODS'
        ? `${held.product === 'RET01' ? '瓶裝牛奶' : '餅乾'} ×${held.qty}`
        : { ...HOLD_NAME, DIRTY_CUP: '髒杯' }[held.kind]
      : '空手';
    $('held').textContent = heldName ?? '';
    const p = sim.player;
    const tasks = p.tasks.map((tk, i) => `${i + 1}.${TASK_NAME[tk.target]}`).join(' → ');
    $('tasklist').textContent = p.action ? `進行中：${TASK_NAME[p.action.target]}${tasks ? ` · ${tasks}` : ''}` : tasks || '—';
    ($('btn-discard') as HTMLButtonElement).disabled = !held;
    ($('btn-cancel') as HTMLButtonElement).disabled = p.tasks.length === 0;

    this.renderHelpers(sim);
    this.renderAuto();

    // 教學提示
    const banner = $('banner');
    if (sim.tutorial.active) {
      const hint = suggestNext(sim);
      const script = DaySimClass.TUTORIAL_SCRIPT;
      const step = Math.max(1, Math.min(sim.tutorial.step, script.length));
      const titles = ['', ...script.map((s) => s.title)];
      banner.hidden = false;
      banner.innerHTML = `<span class="step">教學 ${step}/${script.length}<br>${titles[step] ?? ''}</span><span class="txt">${esc(hint.text)}</span><button id="btn-skip">跳過教學</button>`;
      $('btn-skip').onclick = () => this.command({ type: 'SKIP_TUTORIAL' });
    } else if (sim.phase === 'OPENING') {
      banner.hidden = false;
      const f = forecast(this.content, sim.opening.reputation, sim.game.lattePrice);
      const warns: string[] = [];
      if (sim.stock('FRESH_MILK') < Math.ceil(f.consumption.FRESH_MILK)) warns.push('鮮奶可能不夠');
      if (sim.stock('BEAN') < Math.ceil(f.consumption.BEAN)) warns.push('咖啡豆可能不夠');
      if (sim.stock('TAKEOUT_CUP') < Math.ceil(f.consumption.TAKEOUT_CUP)) warns.push('外帶杯可能不夠');
      banner.innerHTML = `<span class="txt">${mmss(sim.secondsLeft)} 後開店，預計 ${f.low}–${f.high} 位客人點單。${warns.length ? `注意：${warns.join('、')}。` : '開店前可以先磨豆，放到置物檯。'}</span>`;
    } else if (sim.phase === 'CLOSE') {
      banner.hidden = false;
      banner.innerHTML = `<span class="txt">打烊收尾：不再進新客，${Math.ceil(sim.secondsLeft)} 秒內把手上的單做完。</span>`;
    } else {
      banner.hidden = true;
    }
  }

  /** 置物檯三格與店員按鈕。內容變了才重畫，免得點到一半按鈕被換掉。 */
  private renderHelpers(sim: DaySim): void {
    const spec = this.content.stations.HOLD.hold!;
    const held = sim.held;
    const slots = sim.hold.map((_, i) => {
      const it = sim.holdItem(i);
      if (!it) return { cls: 'empty', html: held && held.kind in HOLD_NAME ? '放這格' : '置物檯<br>空', label: `置物檯第 ${i + 1} 格，空的` };
      const h = spec[it.kind as HoldKind];
      const sec = (it.heldTicks ?? 0) / TICKS_PER_SEC;
      const mix = (held?.kind === 'MILK' && it.kind === 'ESPRESSO') || (held?.kind === 'ESPRESSO' && it.kind === 'MILK');
      const note = mix
        ? '合成拿鐵'
        : it.stale
          ? h.wasteSec === null ? `品質 −${h.penalty}` : `快壞 ${Math.max(0, Math.ceil(h.wasteSec - sec))} 秒`
          : `新鮮 ${Math.max(0, Math.ceil(h.goodSec - sec))} 秒`;
      const name = HOLD_NAME[it.kind as HoldKind];
      return { cls: it.stale ? 'stale' : 'fresh', html: `<b>${name}</b><small>${note}</small>`, label: `置物檯第 ${i + 1} 格，${name}，${note}` };
    });
    const c = sim.clerk;
    const clerk = c ? { paused: c.paused, html: c.paused ? `叫店員<br>回來${c.spec.name}` : `店員${c.spec.name}中<br>讓我接手` } : null;
    const key = JSON.stringify([slots, clerk]);
    if (key === this.helpersKey) return;
    this.helpersKey = key;
    const box = $('helpers');
    const want = slots.length + (clerk ? 1 : 0);
    if (box.children.length !== want) {
      box.innerHTML = slots.map((_, i) => `<button data-slot="${i}"></button>`).join('') + (clerk ? '<button id="btn-clerk"></button>' : '');
      box.querySelectorAll<HTMLButtonElement>('[data-slot]').forEach((b) =>
        b.addEventListener('click', () => this.command({ type: 'INTERACT', target: 'HOLD', slot: Number(b.dataset.slot) })),
      );
      document.getElementById('btn-clerk')?.addEventListener('click', () => {
        const now = this.sim?.clerk;
        if (now) this.command({ type: 'CLERK_PAUSE', paused: !now.paused });
      });
    }
    slots.forEach((s, i) => {
      const b = box.children[i] as HTMLButtonElement;
      b.className = `slot ${s.cls}`;
      b.setAttribute('aria-label', s.label);
      if (b.innerHTML !== s.html) b.innerHTML = s.html;
    });
    if (clerk) {
      const b = $('btn-clerk');
      b.className = 'clerk';
      b.setAttribute('aria-pressed', String(clerk.paused));
      b.innerHTML = clerk.html;
    }
  }

  // ───────── 畫面 ─────────

  private show(html: string): void {
    this.stopCountdown();
    this.overlay.className = '';
    this.overlay.hidden = false;
    this.overlay.innerHTML = html;
    this.overlay.scrollTop = 0;
  }

  private showTitle(resumed: boolean): void {
    const persistent = this.store.persistent;
    const hasSave = resumed && readSave(this.store).ok;
    const day = this.session.state.day;
    this.show(`
      <div class="sheet">
        <h1>巷口一杯</h1>
        <p>阿嬤的雜貨店改成了巷口咖啡站。營業 180 秒做美式、拿鐵，補貨架、收銀、洗杯；打烊後決定明天進多少貨、拿鐵賣多少錢。</p>
        <p class="muted">你看到的 ${this.content.economy.day.playedMinutes} 分鐘，代表開店 ${this.content.economy.day.openHours} 小時的一整天；打烊時營收和成本都乘 ${this.content.economy.dayScale}。價格、成本和時薪比照台灣 2026 年底的行情。</p>
        <p class="muted">P0 灰盒原型：圖形都是暫代方塊，重點是手感和三天的經營因果。</p>
        <p class="muted">${VERSION_LABEL}</p>
        ${this.notice ? `<div class="note">${esc(this.notice)}</div>` : ''}
        ${persistent ? '' : '<div class="note">這個環境不能存檔：重新整理或關掉頁面會從頭開始。</div>'}
        <div class="cta">
          ${hasSave ? `<button class="primary" id="t-continue">繼續 Day ${day}</button>` : `<button class="primary" id="t-new">開始營業</button>`}
          ${hasSave ? '<button id="t-new">重新開始新遊戲</button>' : ''}
          <button id="t-help">操作說明</button>
        </div>
        ${this.viewToggleHtml('t')}
        <div class="cta">${this.autoToggleHtml('t')}${this.soundToggleHtml('t')}</div>
        <p class="muted">自動營業會替你接單、做咖啡、補貨、洗杯，也會照建議進貨、自動開隔天。店員和拿鐵價格沿用你上次的選擇。</p>
        <div id="t-extra"></div>
      </div>`);
    $('t-continue')?.addEventListener('click', () => this.afterTitle());
    $('t-new').addEventListener('click', () => {
      if (!hasSave) return this.newGame();
      $('t-extra').innerHTML = `<div class="card"><p>目前的進度（Day ${day}）會被覆蓋。</p><div class="cta" style="margin-top:10px"><button id="t-new-yes" class="primary">確定開新遊戲</button></div></div>`;
      $('t-new-yes').onclick = () => this.newGame();
    });
    $('t-help').addEventListener('click', () => ($('t-extra').innerHTML = helpHtml()));
    this.bindViewToggle('t');
    this.bindSoundToggle('t');
    this.bindAutoToggle('t');
  }

  private afterTitle(): void {
    if (this.session.lastReport && this.session.lastReport.day === this.session.state.day - 1) this.showReport(this.session.lastReport);
    else this.showPlan();
  }

  private newGame(): void {
    clearSave(this.store);
    const seed = `alley-${Date.now().toString(36)}`;
    this.session = new GameSession(this.content, this.store, seed);
    this.showPlan();
  }

  /** 自動營業：結算停一下就準備隔天；第三天是原型的終點，停下來等玩家決定。 */
  private autoAfterReport(r: DayReport): void {
    if (!this.autopilot.on || r.day === LAST_DAY) return;
    this.startCountdown(AUTO_REPORT_SEC, `準備 Day ${r.day + 1}`, () => {
      this.session.goToPlan();
      this.showPlan();
    });
  }

  /** 最近幾天的成績，沒盯著看也能回頭查。 */
  private recentDaysHtml(): string {
    // 舊版日報的金額只算 30 分鐘，不放在一起比
    const days = Object.values(this.session.state.reports)
      .filter((d) => d.dayScale === this.content.economy.dayScale)
      .sort((a, b) => a.day - b.day)
      .slice(-7);
    if (days.length < 2) return '';
    return `<div class="card wide"><h3>最近幾天（全天金額）</h3><table class="days"><tr><th>日</th><th>營業額</th><th>利潤</th><th>星等</th><th>等太久離開</th></tr>
      ${days.map((d) => `<tr><td>Day ${d.day}</td><td>${money(d.revenue)}</td><td class="${d.profit >= 0 ? 'pos' : 'neg'}">${money(d.profit)}</td><td>${d.scoreToday?.toFixed(1) ?? '—'}</td><td>${d.metrics.lost.queue_timeout + d.metrics.lost.order_timeout}</td></tr>`).join('')}
    </table></div>`;
  }

  private showReport(r: DayReport): void {
    const st = reportStats(r);
    const m = r.metrics;
    const up = r.reputationAfter - r.reputationBefore;
    const repTxt = `${r.reputationBefore.toFixed(1)} → ${r.reputationAfter.toFixed(1)}`;
    const scale = r.dayScale ?? 1;
    const served = m.delivered + m.retailSold;
    const expired = r.expired.map((e) => `${this.content.stock[e.stockId].name} ${(e.qty * scale).toLocaleString('zh-TW')} 份`).join('、');
    const util = (['GRINDER', 'ESPRESSO', 'MILK', 'WASH'] as const)
      .map((k) => `${{ GRINDER: '磨豆', ESPRESSO: '義式', MILK: '奶泡', WASH: '洗杯' }[k]} ${st.utilization[k] ?? 0}%`)
      .join('・');
    const lost = m.lost;
    const done3 = r.day === LAST_DAY;
    this.show(`
      <div class="sheet two">
        <h2 class="wide">Day ${r.day} 結算</h2>
        ${done3 ? `<div class="note wide">三天原型跑完了！可以繼續經營 Day 4，或重玩今天換個做法比較看看。${this.autopilot.on ? '自動營業先停在這裡，按下一步就會接著跑。' : ''}</div>` : ''}
        ${scale > 1 ? `<p class="wide">眼前賣給 ${served} 位客人、收 ${money(r.revenue / scale)}，代表全天約 <b>${(served * scale).toLocaleString('zh-TW')}</b> 位。下面的金額都是全天（眼前 × ${scale}）。</p>` : ''}
        <div class="card big3 wide">
          <div><b>${money(r.revenue)}</b><span>全天營業額</span></div>
          <div><b class="${r.profit >= 0 ? 'pos' : 'neg'}">${r.profit >= 0 ? '+' : ''}${money(r.profit)}</b><span>全天利潤</span></div>
          <div><b>${money(r.cashEnd)}</b><span>現金</span></div>
        </div>
        <div class="card">
          <h3>今日星等 <span class="stars">${r.scoreToday === null ? '—' : stars(r.scoreToday)}</span> ${r.scoreToday?.toFixed(1) ?? ''}</h3>
          <p>累積口碑 ${repTxt} <span class="${up >= 0 ? 'pos' : 'neg'}">${up >= 0 ? '▲' : '▼'}</span>　眼前完成 ${m.delivered} 杯咖啡、${m.retailSold} 件零售</p>
          <p class="muted">口碑影響明天的來客數。</p>
        </div>
        ${this.recentDaysHtml()}
        <div class="card">
          <h3>最需要改善</h3>
          ${r.diagnosis.map((d) => `<div class="diag"><b>${esc(d.title)}</b><p class="muted">${esc(d.detail)}</p></div>`).join('')}
        </div>
        <div class="card">
          <h3>客人怎麼說</h3>
          ${r.reviews.map((rv) => `<div class="review"><span class="stars">${stars(rv.stars)}</span><span>「${esc(rv.text)}」</span><span class="muted">— ${esc(rv.segmentName)}</span></div>`).join('')}
        </div>
        <div class="card rows">
          <h3>帳目（全天）</h3>
          <div><span>品項收入</span><span>${money(r.itemRevenue)}</span></div>
          ${r.tips > 0 ? `<div><span>小費</span><span>${money(r.tips)}</span></div>` : ''}
          <div><span>原料成本（已售）</span><span>−${money(r.cogs)}</span></div>
          <div><span>浪費（報廢、過期）</span><span>−${money(r.waste)}</span></div>
          <div><span>固定費（店租、水電、雜支）</span><span>−${money(r.fixed)}</span></div>
          ${r.clerk ? `<div><span>店員薪水（${this.content.staff[r.clerk].name}）</span><span>−${money(r.wage ?? 0)}</span></div>` : ''}
          <div><b>利潤</b><b>${money(r.profit)}</b></div>
          <p class="muted">進貨花的錢在採購時就從現金扣了，所以不會在利潤裡再扣一次。${expired ? `今天過期：${esc(expired)}。` : ''}</p>
        </div>
        <div class="card rows">
          <h3>營業診斷（眼前 ${this.content.economy.day.playedMinutes} 分鐘）</h3>
          <div><span>來店候選客</span><span>${m.candidates}</span></div>
          <div><span>嫌貴沒進來</span><span>${lost.price_rejected}</span></div>
          <div><span>缺貨</span><span>${lost.out_of_stock + lost.shelf_empty}</span></div>
          <div><span>等太久離開</span><span>${lost.queue_timeout + lost.order_timeout}</span></div>
          <div><span>沒座位 / 隊伍滿</span><span>${lost.no_seat} / ${lost.queue_full}</span></div>
          <div><span>接單完成率</span><span>${st.completion}%</span></div>
          <div><span>等待中位（成功 / 放棄）</span><span>${st.medianWaitSec} / ${st.medianFailWaitSec} 秒</span></div>
          <div><span>走路時間比例</span><span>${st.walkPct}%</span></div>
          <div><span>在站前等機器</span><span>${st.stationWaitSec} 秒</span></div>
          <div><span>浪費率</span><span>${st.wastePct}%</span></div>
          <div><span>放上置物檯 / 放到報廢</span><span>${m.holdPut ?? 0} / ${m.holdWasted ?? 0}</span></div>
          ${r.clerk ? `<div><span>店員完成的工作</span><span>${this.content.staff[r.clerk].name} ${m.clerkTasks ?? 0} 次</span></div>` : ''}
          <p class="muted">工作站使用率：${util}</p>
        </div>
        <div class="cta wide">
          <button class="primary" id="r-next">下一步：Day ${r.day + 1} 計畫</button>
          <button id="r-replay">重玩 Day ${r.day}（同一批客人）</button>
          ${this.dev ? '<button id="r-export">複製本日日誌（開發）</button>' : ''}
        </div>
        <div id="r-extra" class="wide"></div>
      </div>`);
    $('r-next').onclick = () => {
      this.session.goToPlan();
      this.showPlan();
    };
    $('r-replay').onclick = () => {
      this.session.replayLatest();
      this.showPlan();
    };
    $('r-export')?.addEventListener('click', async () => {
      const data = JSON.stringify({ report: r, save: exportSave(this.store) }, null, 1);
      try {
        await navigator.clipboard.writeText(data);
        $('r-extra').textContent = '已複製';
      } catch {
        $('r-extra').innerHTML = `<textarea style="width:100%;height:160px">${esc(data)}</textarea>`;
      }
    });
  }

  private showPlan(): void {
    const s = this.session;
    const state = s.state;
    const auto = this.autopilot.on;
    const plan: DayPlan = auto ? autoPlan(this.content, s.state) : structuredClone(s.draft);
    plan.day = state.day;
    const content = this.content;
    const isFirst = state.day === 1 && state.lots.length === 0;
    // 自動營業的計畫可能因為錢不夠而少進，第一次畫不要再補回建議量
    let autoRestock = !auto || checkPlan(this.content, state, s.draft).ok;
    const latteBase = content.recipes.DR02.basePrice;
    const { dayScale: scale, day: hours } = content.economy;
    const full = (n: number) => (n * scale).toLocaleString('zh-TW');
    const suggested = () => suggestPurchase(content, state, plan.lattePrice);
    const others = RESTOCK_IDS;

    const render = () => {
      const f = forecast(content, state.reputation, plan.lattePrice);
      const sug = suggested();
      applyRestockChoice(plan, sug, autoRestock, isFirst);
      const cost = purchaseCost(content, plan.purchase);
      const check = checkPlan(content, state, plan);
      const bounds = priceBounds(content, content.recipes.DR02.basePrice);
      const studentA = acceptanceProbability(content, 2.2, plan.lattePrice, latteBase);
      const officeA = acceptanceProbability(content, 1.2, plan.lattePrice, latteBase);
      const priceHint =
        plan.lattePrice > latteBase
          ? `學生大約 ${Math.round(studentA * 100)}% 會買、上班族 ${Math.round(officeA * 100)}%。`
          : plan.lattePrice < latteBase
            ? '便宜吸引更多人，但每杯賺得少，也可能排更長的隊。'
            : '基準價：多數客人可以接受。';
      const row = (id: StockId) => {
        const spec = content.stock[id];
        const have = qtyValidOn(state.lots, id, state.day);
        const expiringTomorrow = state.lots.filter((l) => l.stockId === id && l.expiryDay === state.day).reduce((a, l) => a + l.qty, 0);
        return `<div class="stepper">
          <div class="name"><b>${spec.name}</b><span>在庫 ${full(have)} 份${expiringTomorrow ? `（${full(expiringTomorrow)} 份今天收店後到期）` : ''}・預估用 ${full(Math.round(f.consumption[id]))}・建議 +${full(sug[id])}・每份 ${spec.portionCost} 元${spec.shelfLifeDays ? `・保存 ${spec.shelfLifeDays} 天` : ''}</span></div>
          <button data-dec="${id}" aria-label="${spec.name}少 ${scale} 份">−</button>
          <span class="val" aria-live="polite">+${full(plan.purchase[id])}</span>
          <button data-inc="${id}" aria-label="${spec.name}多 ${scale} 份">＋</button>
        </div>`;
      };
      const prev = s.lastReport && s.lastReport.day === state.day - 1 && s.lastReport.dayScale === scale ? s.lastReport : null;
      this.show(`
        <div class="sheet two">
          <h2 class="wide">Day ${state.day} 開店計畫</h2>
          ${prev ? `<p class="muted wide">昨天全天：營業額 ${money(prev.revenue)}・利潤 ${money(prev.profit)}・${prev.diagnosis[0] ? esc(prev.diagnosis[0].title) : ''}</p>` : ''}
          ${isFirst ? '<div class="note wide">第一次開店，已經照預設方案幫你備好貨。豆子和鮮奶可以自己改。</div>' : ''}
          <div class="card">
            <h3>明日預報</h3>
            <p>全天約 <b>${full(f.low)}–${full(f.high)}</b> 位客人點單，營業時你會看到其中 ${f.low}–${f.high} 位（口碑 ★${state.reputation.toFixed(1)}）。實際會受價格和排隊影響。</p>
          </div>
          <div class="card">
            <h3>進貨（全天份）</h3>
            <p class="muted">營業時眼前的 1 份代表全天 ${scale} 份，所以一次加減 ${scale} 份。</p>
            ${row('BEAN')}
            ${row('FRESH_MILK')}
            ${
              isFirst
                ? `<p class="muted">另備：瓶裝牛奶 ${full(plan.purchase.BOTTLED_MILK)}、餅乾 ${full(plan.purchase.COOKIE)}、外帶杯 ${full(plan.purchase.TAKEOUT_CUP)} 份。</p>`
                : plan.rescue
                  ? '<p class="muted">保底開店不自動補零售和外帶杯；要的話可以先取消保底。</p>'
                  : `<label class="check"><input type="checkbox" id="pl-auto" ${autoRestock ? 'checked' : ''}><span>零售與外帶杯照建議補貨：瓶裝牛奶 +${full(sug.BOTTLED_MILK)}、餅乾 +${full(sug.COOKIE)}、外帶杯 +${full(sug.TAKEOUT_CUP)}（${money(others.reduce((a, id) => a + sug[id] * content.stock[id].unitCost, 0))}）</span></label>`
            }
          </div>
          <div class="card">
            <h3>拿鐵售價</h3>
            <div class="stepper">
              <div class="name"><b>拿鐵</b><span>${priceHint} 範圍 ${bounds.min}–${bounds.max}</span></div>
              <button id="pl-pdec" aria-label="拿鐵降價 5 元" ${plan.lattePrice <= bounds.min ? 'disabled' : ''}>−</button>
              <span class="val">${plan.lattePrice}</span>
              <button id="pl-pinc" aria-label="拿鐵漲價 5 元" ${plan.lattePrice >= bounds.max ? 'disabled' : ''}>＋</button>
            </div>
            <p class="muted">美式固定 ${content.recipes.DR01.basePrice} 元、瓶裝牛奶 ${content.recipes.RET01.basePrice}、餅乾 ${content.recipes.RET02.basePrice}。價格比照台灣 2026 年底的平價咖啡店和超商。</p>
          </div>
          <div class="card">
            <h3>今天的店員</h3>
            <div class="jobs" role="group" aria-label="店員做什麼">
              <button data-job="" aria-pressed="${!plan.clerk}" ${plan.rescue ? 'disabled' : ''}>不請<small>$0</small></button>
              ${JOBS.map((j) => `<button data-job="${j}" aria-pressed="${plan.clerk === j}" ${plan.rescue ? 'disabled' : ''}>${content.staff[j].name}<small>${money(content.staff[j].wage)}</small></button>`).join('')}
            </div>
            <p class="muted">${plan.rescue ? '保底開店不能請店員。' : plan.clerk ? `${content.staff[plan.clerk].desc}整天只做這件事。時薪 ${money(content.staff[plan.clerk].hourlyWage)} × ${hours.openHours} 小時 = 一天 ${money(content.staff[plan.clerk].wage)}，收店時付。` : `薪水是時薪 ${money(content.staff.CASHIER.hourlyWage)} × 開店 ${hours.openHours} 小時。客人多的時候，收銀和磨豆比較容易賺回薪水；客人少就不一定。`}</p>
          </div>
          <div class="card rows">
            <div><span>現金</span><span>${money(state.cash)}</span></div>
            <div><span>這次進貨</span><span>−${money(cost)}</span></div>
            <div><span>${plan.rescue ? '今天固定費（收店時從收入付，付不出的免收）' : '店租、水電、雜支（一天，收店時付）'}</span><span>−${money(plan.rescue ? content.economy.rescue.fixedCost : content.economy.fixedCostPerDay)}</span></div>
            ${plan.clerk ? `<div><span>店員薪水（${content.staff[plan.clerk].name}，收店時付）</span><span>−${money(wageOf(content, plan))}</span></div>` : ''}
            <div><b>進貨後現金</b><b>${money(state.cash - cost)}</b></div>
          </div>
          ${check.ok ? '' : `<p class="err wide">${esc(check.reason)}</p>`}
          ${s.canRescue ? `<label class="check wide"><input type="checkbox" id="pl-rescue" ${plan.rescue ? 'checked' : ''}><span>保底開店：現金不夠付固定費 ${money(content.economy.fixedCostPerDay)}，所以可以改成縮減營業。送 ${full(content.economy.rescue.freeBeans)} 份豆和 ${full(content.economy.rescue.freeCups)} 個外帶杯，全天只來 ${full(content.economy.rescue.customers)} 位客人（眼前 ${content.economy.rescue.customers} 位），固定費 ${money(content.economy.rescue.fixedCost)} 收店時從收入付，不夠的免收（不計目標）。</span></label>` : ''}
          <div class="cta wide">
            <button class="primary" id="pl-go" ${check.ok ? '' : 'disabled'}>確認計畫並開店</button>
            ${s.lastPlayed && s.lastPlayed.day === state.day - 1 ? `<button id="pl-replay">改成重玩 Day ${state.day - 1}</button>` : ''}
          </div>
        </div>`);
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-inc]').forEach((b) =>
        b.addEventListener('click', () => {
          const id = b.dataset.inc as StockId;
          plan.purchase[id] = (plan.purchase[id] ?? 0) + 1;
          render();
        }),
      );
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-dec]').forEach((b) =>
        b.addEventListener('click', () => {
          const id = b.dataset.dec as StockId;
          plan.purchase[id] = Math.max(0, (plan.purchase[id] ?? 0) - 1);
          render();
        }),
      );
      $('pl-pdec').onclick = () => {
        plan.lattePrice = clampPrice(content, latteBase, plan.lattePrice - 5);
        render();
      };
      $('pl-pinc').onclick = () => {
        plan.lattePrice = clampPrice(content, latteBase, plan.lattePrice + 5);
        render();
      };
      this.overlay.querySelectorAll<HTMLButtonElement>('[data-job]').forEach((b) =>
        b.addEventListener('click', () => {
          if (b.dataset.job) plan.clerk = b.dataset.job as ClerkJob;
          else delete plan.clerk;
          render();
        }),
      );
      const restock = document.getElementById('pl-auto') as HTMLInputElement | null;
      if (restock) restock.onchange = () => {
        autoRestock = restock.checked;
        render();
      };
      const resc = document.getElementById('pl-rescue') as HTMLInputElement | null;
      if (resc) resc.onchange = () => {
        plan.rescue = resc.checked;
        if (plan.rescue) delete plan.clerk;
        if (plan.rescue) for (const id of STOCK_IDS) plan.purchase[id] = 0;
        else {
          const sug = suggested();
          plan.purchase.BEAN = sug.BEAN;
          plan.purchase.FRESH_MILK = sug.FRESH_MILK;
        }
        render();
      };
      document.getElementById('pl-replay')?.addEventListener('click', () => {
        s.replayLatest();
        this.showPlan();
      });
      $('pl-go').onclick = () => {
        const res = s.confirmPlan(plan);
        if (!res.ok) return render();
        this.enterService(false);
      };
    };
    render();
    if (auto) {
      this.startCountdown(AUTO_PLAN_SEC, '照這份計畫開店', () => {
        const res = s.confirmPlan(plan);
        if (res.ok) this.enterService(false);
        else render();
      });
    }
  }

  private enterService(resumedMidDay: boolean): void {
    this.overlay.hidden = true;
    this.overlay.innerHTML = '';
    this.reportShown = false;
    this.eventCursor = 0;
    this.lastPace = '';
    this.helpersKey = '';
    this.stopCountdown();
    this.autopilot.reset();
    this.renderAuto();
    void this.keepAwake();
    $('helpers').innerHTML = '';
    this.clock.resume();
    $('toasts').innerHTML = '';
    if (resumedMidDay && this.notice) this.toast(this.notice, 'warn');
    if (this.session.saveError) this.toast('目前尚未保存：瀏覽器拒絕寫入存檔', 'bad');
    if (this.dev) this.clock.speed = Number(new URLSearchParams(location.search).get('speed') ?? '1') || 1;
  }
}

function helpHtml(): string {
  return `<div class="card"><h3>怎麼玩</h3><ul class="help">
    <li><b>點站點</b>：店長自己走過去操作；可以連點排入最多 3 件待辦。</li>
    <li><b>美式</b>：磨豆 → 拿咖啡粉放進義式機 → 拿濃縮到出餐台。</li>
    <li><b>拿鐵</b>：同上，另外打奶泡，也拿到出餐台合成。</li>
    <li>機器啟動後會自己跑，可以先去做別的事。好了要盡快拿，放太久會扣品質或報廢。</li>
    <li><b>置物檯</b>：可以先放做好的咖啡粉、濃縮、奶泡，最多 3 樣。拿著奶泡點濃縮那格（或反過來）會合成一杯拿鐵。放太久會扣品質，濃縮 45 秒、奶泡 35 秒報廢，收店沒用完也算浪費。</li>
    <li><b>整天結算</b>：營業時看到的 1 位客人、1 份貨，代表全天同樣的 20 位、20 份。打烊時營收、進貨和浪費都換成全天，店租和薪水也是一整天的。</li>
    <li><b>店員</b>：開店前在計畫頁選一種工作，薪水照時薪算。營業中可以按「讓我接手」請他先停手。</li>
    <li><b>自動營業</b>：點畫面左下的「自動營業」就會自己接單、做咖啡、補貨、洗杯，打烊後照建議進貨再開隔天。你一點畫面就換你做，停手 ${RESUME_SEC} 秒後它會接回來，手上的東西不會不見。切到別的畫面一樣會暫停。</li>
    <li><b>內場與外場</b>：檯面隔開，客人只在外場。店長和店員從左邊的出入口進出，去補貨、收桌子。</li>
    <li>人和人不能互相穿過，前面有人會等一下或繞路。</li>
    <li><b>收銀</b>：點收銀台或排隊的客人來接單、結帳。</li>
    <li><b>零售</b>：貨架空了就點倉庫拿貨，再點貨架補上。</li>
    <li><b>內用</b>：客人喝完會留下髒杯，收去洗杯台，座位才會空出來。</li>
    <li>拿錯東西可以按「丟棄」（會算浪費）。</li>
    <li>電腦：<span class="kbd">WASD</span>/<span class="kbd">方向鍵</span> 移動、<span class="kbd">空白</span>/<span class="kbd">E</span> 操作身邊的站點、<span class="kbd">Q</span> 丟棄、<span class="kbd">X</span> 取消待辦、<span class="kbd">Esc</span> 暫停。滑鼠點擊也可以。</li>
  </ul></div>`;
}
