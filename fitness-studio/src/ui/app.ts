import type Phaser from 'phaser';
import { GameClock } from '../core/game_clock';
import { GameSession } from '../core/session';
import type { Actor, StudioSim } from '../core/simulation';
import { coachDef, economy, goalDef } from '../domain/content';
import { GEAR_MOVES, type Move } from '../domain/gear';
import { stageOf, stepPtPrice } from '../domain/members';
import { cycleSlot, canAfford } from '../domain/schedule';
import type { PayMode } from '../domain/types';
import { exportSave, importSave } from '../persistence/game_save';
import type { SaveStore } from '../persistence/save_store';
import { createGame, type View, type WorldScene } from '../presentation/world_scene';
import { html, type UINode } from './node';
import { confirmNew, demoControls, demoHead, demoPanel, helpSheet, infoSheet, liveControls, liveHead, livePanel, monthScreen, partsText, pauseSheet, planFooter, planScreen, reportScreen, titleScreen, type PlanUi, type Tab } from './screens';
import { Sfx } from './sfx';

type Mode = 'title' | 'plan' | 'live' | 'report' | 'month' | 'demo';
const PREF_KEY = 'upstairs-class.prefs.v1';
/** 自動連續營業時，結算頁停幾秒。 */
const REPORT_SEC = 10;

/** 倍速的刻度換過幾次；存的偏好比這個舊就換算。 */
const PACE = 2;
export class App {
  private session: GameSession;
  private hasSave: boolean;
  private note: string | null;
  private mode: Mode = 'title';
  private readonly clock = new GameClock();
  private readonly sfx = new Sfx();
  private game: Phaser.Game | null = null;
  private view: View = 'all';
  private auto = false;
  private ui: PlanUi = { tab: 'schedule', pay: 'COMMISSION', exportText: null, importOpen: false, importError: null, autoSchedule: false, error: null, auto: false };
  /** 器材檢視：看哪個動作、慢動作、停住、鏡頭，和離開後回哪裡。 */
  private demo: { id: Move; slow: boolean; paused: boolean; view: View; back: 'title' | 'plan' | 'live' } = { id: GEAR_MOVES[0]!.id, slow: false, paused: false, view: 'near', back: 'title' };
  private countdown: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private modalFrom: 'pause' | null = null;
  private evSeen = 0;
  private last: Record<string, string> = {};
  private lastSlot = -2;
  private pressing = false;
  private lastUi = 0;
  private lastScroll = 0;

  constructor(private readonly store: SaveStore, private readonly seed: string) {
    const r = GameSession.resume(store, seed);
    this.session = r.session;
    this.hasSave = r.resumed;
    this.note = r.note;
    this.loadPrefs();
    document.addEventListener('click', (e) => {
      this.sfx.unlock();
      const el = (e.target as Element | null)?.closest?.('[data-act]');
      if (el) { e.preventDefault(); this.act((el as HTMLElement).dataset.act!, el.getAttribute('aria-disabled') === 'true'); }
      else if (this.countdown !== null && (e.target as Element).closest('#panel')) this.hold();
    });
    // 手指還按著時先不換掉畫面，按鈕才不會點到一半消失
    document.addEventListener('pointerdown', () => { this.pressing = true; }, true);
    const release = (): void => { setTimeout(() => { this.pressing = false; }, 0); };
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
    for (const ev of ['wheel', 'touchmove'] as const) this.el('panel').addEventListener(ev, () => { this.lastScroll = Date.now(); }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!this.el('modal').hidden) this.act(this.modalFrom === 'pause' ? 'resume' : 'close', false);
      else if (this.mode === 'live') this.act('pause', false);
      else if (this.mode === 'demo') this.act('demo-exit', false);
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.mode === 'live' && !this.auto) this.act('pause', false); });
    this.render();
  }

  private el(id: string): HTMLElement { return document.getElementById(id)!; }
  private get s() { return this.session.state; }

  private loadPrefs(): void {
    try {
      const p = JSON.parse(this.store.get(PREF_KEY) ?? '{}') as { view?: string; muted?: boolean; speed?: number; pace?: number; auto?: boolean; autoSchedule?: boolean };
      this.sfx.muted = !!p.muted;
      this.view = p.view === 'near' ? 'near' : 'all';
      // 0.6 起一堂課的時間約是以前的兩倍：以前選的倍速加一級，一天的長短才跟原來差不多；新玩家從 2 倍開始
      const sp = [1, 2, 4].includes(p.speed ?? 0) || p.speed === 8 ? p.speed! : 1;
      this.clock.speed = p.pace === PACE ? sp : Math.min(8, sp * 2);
      this.auto = this.ui.auto = !!p.auto;
      this.ui.autoSchedule = this.session.autoSchedule = !!p.autoSchedule;
    } catch { this.clock.speed = 2; /* 偏好讀不到就用預設 */ }
  }
  private get nowView(): View { return this.mode === 'demo' ? this.demo.view : this.view; }
  /** 現場的鏡頭：看全場或拉近。按鈕上寫的是按下去會變成什麼。 */
  private showView(): void {
    const v = this.nowView;
    this.el('view').textContent = v === 'near' ? '看全場' : '拉近';
    (this.game?.scene.getScene('world') as WorldScene | undefined)?.setView(v);
  }
  private savePrefs(): void {
    try { this.store.set(PREF_KEY, JSON.stringify({ view: this.view, muted: this.sfx.muted, speed: this.clock.speed, pace: PACE, auto: this.auto, autoSchedule: this.ui.autoSchedule })); } catch { /* 不影響遊戲 */ }
  }

  // ───────── 畫面 ─────────
  private put(id: string, n: UINode | null): void {
    const h = n ? html(n) : '';
    if (this.last[id] === h) return;
    this.last[id] = h;
    this.el(id).innerHTML = h;
  }
  private render(scrollTop = false): void {
    this.el('app').dataset.mode = this.mode;
    const live = this.mode === 'live' && this.session.sim;
    const demo = this.mode === 'demo';
    this.put('status', live ? liveHead(this.session.sim!) : demo ? demoHead(this.demo.id) : null);
    this.put('controls', live ? liveControls({ speed: this.clock.speed, auto: this.auto }) : demo ? demoControls(this.demo) : null);
    this.put('foot', this.mode === 'plan' ? planFooter(this.s, this.ui) : null);
    switch (this.mode) {
      case 'title': this.put('panel', titleScreen({ hasSave: this.hasSave, note: this.note, day: this.s.day, persistent: this.store.persistent })); break;
      case 'plan': this.put('panel', planScreen(this.s, this.ui)); break;
      case 'live': this.put('panel', livePanel(this.session.sim!)); break;
      case 'report': this.put('panel', reportScreen(this.s, this.session.lastReport!, { auto: this.auto, countdown: this.countdown, saveError: this.session.saveError })); break;
      case 'month': this.put('panel', monthScreen(this.s)); break;
      case 'demo': this.put('panel', demoPanel(this.demo.id)); break;
    }
    if (scrollTop) this.el('panel').scrollTop = 0;
  }
  private modal(n: UINode | null, from: 'pause' | null = null): void {
    this.modalFrom = n ? from : null;
    this.el('modal').hidden = !n;
    this.put('modal', n);
  }
  private toast(text: string, cls = ''): void {
    const t = document.createElement('div');
    t.className = `toast ${cls}`;
    t.textContent = text;
    const box = this.el('toasts');
    box.append(t);
    while (box.children.length > 2) box.firstElementChild!.remove();
    setTimeout(() => t.remove(), 2600);
  }

  // ───────── 流程 ─────────
  private toPlan(): void {
    this.stopCountdown();
    this.session.goToPlan();
    this.mode = 'plan';
    this.ui = { ...this.ui, tab: 'schedule', error: null, exportText: null, importOpen: false, importError: null };
    this.render(true);
    if (!this.s.introSeen) { this.modal(helpSheet(this.s)); }
  }
  private open(): void {
    const err = this.session.startDay();
    if (err) { this.ui.error = err; this.render(); return; }
    this.ui.error = null;
    this.mode = 'live';
    this.evSeen = 0;
    this.lastSlot = -2;
    this.clock.resume();
    this.render(true);
    this.showView();
    this.wakeStage();
  }
  private wakeStage(): void {
    if (!this.game) this.game = createGame(this.el('game'), { clock: this.clock, view: () => this.nowView, getSim: () => (this.mode === 'live' ? this.session.sim : null), demo: () => (this.mode === 'demo' ? { id: this.demo.id, speed: this.demo.paused ? 0 : this.demo.slow ? 0.5 : 1 } : null), onActor: (a) => this.tapActor(a), afterFrame: () => this.afterFrame() });
    else { this.game.loop.wake(); this.game.scale.getParentBounds(); this.game.scale.refresh(); }
  }

  // ───────── 器材檢視：不讀寫存檔，營業中進來時那天先停著 ─────────
  private openDemo(): void {
    this.stopCountdown();
    this.demo = { ...this.demo, paused: false, view: 'near', back: this.mode === 'live' ? 'live' : this.mode === 'plan' ? 'plan' : 'title' };
    if (this.mode === 'live') this.clock.pause();
    this.modal(null);
    this.mode = 'demo';
    this.render(true);
    this.showView();
    this.wakeStage();
  }
  private closeDemo(): void {
    this.mode = this.demo.back;
    if (this.mode !== 'live') { this.game?.loop.sleep(); return this.render(true); }
    this.render(true);
    this.showView();
    this.modal(pauseSheet({ muted: this.sfx.muted, auto: this.auto }), 'pause');
  }
  private afterFrame(): void {
    const sim = this.session.sim;
    if (this.mode !== 'live' || !sim) return;
    this.showEvents(sim);
    if (sim.phase === 'DONE') return this.closeDay();
    if (this.pressing || Date.now() - this.lastUi < 100) return;
    this.lastUi = Date.now();
    this.put('status', liveHead(sim));
    this.put('panel', livePanel(sim));
    if (sim.slot !== this.lastSlot) {
      this.lastSlot = sim.slot;
      const now = document.getElementById('now-row');
      const p = this.el('panel');
      // 玩家自己在捲課表時不搶
      if (now && Date.now() - this.lastScroll > 8000) p.scrollTo({ top: Math.max(0, now.offsetTop - p.offsetTop - 70), behavior: 'smooth' });
      if (sim.slot === 6) { this.toast('下班人潮來了'); this.sfx.play('rush'); }
    }
  }
  private showEvents(sim: StudioSim): void {
    for (; this.evSeen < sim.events.length; this.evSeen++) {
      const e = sim.events[this.evSeen]!;
      this.toast(e.text, e.kind === 'leave' ? 'bad' : e.kind === 'join' || e.kind === 'renew' ? 'good' : '');
      this.sfx.play(e.kind === 'leave' ? 'bad' : e.kind === 'join' || e.kind === 'renew' ? 'serve' : 'ready');
    }
  }
  private closeDay(): void {
    this.session.commitDay();
    this.game?.loop.sleep();
    this.modal(null);
    const full = this.s.day > economy.days && !this.s.monthSeen;
    this.mode = 'report';
    if (this.auto && !full) this.startCountdown();
    this.render(true);
  }
  private startCountdown(): void {
    this.stopCountdown();
    this.countdown = REPORT_SEC;
    this.timer = setInterval(() => {
      if (this.countdown === null || document.hidden) return;
      this.countdown--;
      if (this.countdown <= 0) { this.stopCountdown(); this.session.goToPlan(); this.open(); } else this.render();
    }, 1000);
  }
  private stopCountdown(): void { if (this.timer) clearInterval(this.timer); this.timer = null; this.countdown = null; }
  private hold(): void { this.stopCountdown(); this.render(); }

  private tapActor(a: Actor): void {
    const sim = this.session.sim;
    if (!sim || this.clock.isPaused) return;
    if (sim.act(a)) { this.showEvents(sim); return; }
    if (a.role === 'COACH') { this.toast(`${coachDef(a.ref).name}・今天教了 ${sim.engine.taughtBy(a.ref)} 堂`); return; }
    const m = sim.engine.member(a.ref);
    this.toast(m ? `${m.name}・${goalDef(m.goal).name}（${partsText(goalDef(m.goal).plan)}）・「${stageOf(m)}」` : `${a.name}・第一次來體驗`);
  }

  // ───────── 按鈕 ─────────
  private act(raw: string, off: boolean): void {
    const [cmd, a, b] = raw.split(':') as [string, string?, string?];
    const s = this.s;
    const ses = this.session;
    const refuse = (msg: string | null): void => { if (msg) this.modal(infoSheet('現在還不行', msg)); else this.render(); };
    switch (cmd) {
      case 'new':
        this.modal(null);
        this.session = new GameSession(this.store, this.hasSave || s.day > 1 ? `up-${Date.now().toString(36)}` : this.seed);
        this.session.autoSchedule = this.ui.autoSchedule;
        this.session.persist('PLAN');
        this.hasSave = true;
        this.note = null;
        return this.toPlan();
      case 'continue': return this.toPlan();
      case 'ask-new': return this.modal(confirmNew());
      case 'help': return this.modal(helpSheet(this.mode === 'title' ? null : s), this.modalFrom);
      case 'close':
        if (this.mode === 'plan' && !s.introSeen) { s.introSeen = true; ses.persist('PLAN'); }
        if (this.modalFrom === 'pause') return this.modal(pauseSheet({ muted: this.sfx.muted, auto: this.auto }), 'pause');
        return this.modal(null);
      case 'home': ses.persist('PLAN'); this.hasSave = true; this.note = null; this.mode = 'title'; return this.render(true);

      // 營業中
      case 'pause': this.clock.pause(); return this.modal(pauseSheet({ muted: this.sfx.muted, auto: this.auto }), 'pause');
      case 'resume': this.modal(null); this.clock.resume(); return;
      case 'speed': this.clock.speed = Number(a); this.savePrefs(); return this.render();
      case 'view':
        if (this.mode === 'demo') { this.demo.view = this.demo.view === 'near' ? 'all' : 'near'; return this.showView(); }
        this.view = this.view === 'near' ? 'all' : 'near'; this.savePrefs(); return this.showView();

      // 器材檢視
      case 'demo': return this.openDemo();
      case 'demo-exit': return this.closeDemo();
      case 'demo-slow': this.demo.slow = !this.demo.slow; return this.render();
      case 'demo-pause': this.demo.paused = !this.demo.paused; return this.render();
      case 'demo-go': case 'demo-prev': case 'demo-next': {
        const i = GEAR_MOVES.findIndex((m) => m.id === (cmd === 'demo-go' ? a : this.demo.id)), n = GEAR_MOVES.length;
        this.demo.id = GEAR_MOVES[(i + (cmd === 'demo-prev' ? n - 1 : cmd === 'demo-next' ? 1 : 0)) % n]!.id;
        this.demo.paused = false;
        this.demo.view = 'near';
        this.render();
        return this.showView();
      }
      case 'auto': {
        this.auto = this.ui.auto = !this.auto;
        this.savePrefs();
        if (!this.auto) this.stopCountdown();
        this.render();
        if (this.modalFrom === 'pause') this.modal(pauseSheet({ muted: this.sfx.muted, auto: this.auto }), 'pause');
        return;
      }
      case 'mute': this.sfx.muted = !this.sfx.muted; this.savePrefs(); return this.modal(pauseSheet({ muted: this.sfx.muted, auto: this.auto }), 'pause');
      case 'restart-day': this.modal(null); this.mode = 'plan'; this.game?.loop.sleep(); ses.sim = null; ses.stage = 'PLAN'; ses.persist('PLAN'); return this.render(true);
      case 'move': if (ses.sim) { ses.sim.askMove(a!); this.showEvents(ses.sim); this.render(); } return;

      // 結算
      case 'hold': return this.hold();
      case 'plan':
        this.stopCountdown();
        if (s.day > economy.days && !s.monthSeen) { this.mode = 'month'; return this.render(true); }
        return this.toPlan();
      case 'month-ok': s.monthSeen = true; ses.persist('PLAN'); return this.toPlan();

      // 開店前
      case 'tab': this.ui.tab = a as Tab; this.ui.error = null; return this.render(true);
      case 'slot': {
        ses.setPlan(cycleSlot(s, a!, Number(b)));
        this.ui.error = null;
        return this.render();
      }
      case 'suggest': ses.suggest(); this.ui.error = null; return this.render();
      case 'auto-schedule': this.ui.autoSchedule = ses.autoSchedule = !this.ui.autoSchedule; this.savePrefs(); if (this.ui.autoSchedule) ses.suggest(); return this.render();
      case 'open': return this.open();
      case 'pay': this.ui.pay = a as PayMode; return this.render();
      case 'hire': return refuse(ses.hire(a!, this.ui.pay));
      case 'setpay': return refuse(ses.setPay(a!, b as PayMode));
      case 'dismiss': return refuse(ses.dismiss(a!));
      case 'price': {
        let p = structuredClone(s.plan.prices);
        const d = b === 'up' ? 1 : -1;
        if (a === 'disc') { const i = economy.discounts.indexOf(p.discount); p.discount = economy.discounts[Math.max(0, Math.min(economy.discounts.length - 1, i + d))]!; }
        else if (a === 'GROUP') { const r = economy.price.GROUP; p.GROUP = Math.max(r.min, Math.min(r.max, p.GROUP + d * r.step)); }
        else p = stepPtPrice(p, Number(a!.slice(2)), d);
        ses.setPlan({ ...s.plan, prices: p });
        return this.render();
      }
      case 'plans-open': this.ui.plansOpen = !this.ui.plansOpen; return this.render();
      case 'setup-open': this.ui.setupOpen = !this.ui.setupOpen; return this.render();
      case 'ad':
        if (!s.plan.ad && !canAfford(s, s.coaches, true)) return refuse('可動用現金不夠付明天的廣告和固定費');
        ses.setPlan({ ...s.plan, ad: !s.plan.ad });
        return this.render();
      case 'accept': ses.setPlan({ ...s.plan, acceptNew: !s.plan.acceptNew }); return this.render();
      case 'export': ses.persist('PLAN'); this.ui.exportText = exportSave(this.store); this.ui.importOpen = false; return this.render();
      case 'copy': {
        const box = document.getElementById('export-box') as HTMLTextAreaElement | null;
        box?.focus(); box?.select();
        void navigator.clipboard?.writeText(this.ui.exportText ?? '').then(() => this.modal(infoSheet('複製好了', '貼到備忘錄之類的地方保存。')), () => this.modal(infoSheet('沒辦法自動複製', '文字已經選好，請用鍵盤或長按選單複製。')));
        return;
      }
      case 'import': this.ui.importOpen = !this.ui.importOpen; this.ui.exportText = null; this.ui.importError = null; return this.render();
      case 'do-import': {
        const text = (document.getElementById('import-box') as HTMLTextAreaElement | null)?.value ?? '';
        const r = importSave(this.store, text);
        if (!r.ok) { this.ui.importError = r.reason === 'other_shop' ? '這是別家店的存檔，這裡不能讀。' : r.reason === 'too_new' ? '這份存檔的版本比較新。' : r.reason === 'empty' ? '還沒貼上存檔文字。' : '存檔內容不完整，沒有讀取，現在的進度還在。'; return this.render(); }
        ses.load(r.save);
        this.ui.importOpen = false;
        this.toPlan();
        if (r.upgraded) this.modal(infoSheet('存檔更新好了', r.upgraded));
        return;
      }
      default:
    }
  }
}
