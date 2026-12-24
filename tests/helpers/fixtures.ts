import { DaySim } from '../../src/core/simulation';
import { GameSession, newGameState } from '../../src/core/session';
import { getContent } from '../../src/domain/content';
import { applyPlan, defaultPlan } from '../../src/domain/daily_plan';
import type { DayPlan, GameState } from '../../src/domain/types';
import { makeBot } from '../../src/dev/bot';
import { MemoryStore } from '../../src/persistence/save_store';

export const content = getContent();
/** 整天是眼前的幾倍；帳本金額 = 單價 × DAY。 */
export const DAY = content.economy.dayScale;

export function openingState(seed = 'test-seed', mutate?: (plan: DayPlan) => void, before?: (state: GameState) => void): { state: GameState; plan: DayPlan } {
  const s0 = newGameState(content, seed);
  s0.tutorialDone = true;
  before?.(s0);
  const plan = defaultPlan(content, s0);
  mutate?.(plan);
  const applied = applyPlan(content, s0, plan);
  if (!applied.ok) throw new Error(applied.reason);
  return { state: applied.state, plan };
}

export function playDayWithBot(seed = 'test-seed', mutate?: (plan: DayPlan) => void, slowFactor = 1): DaySim {
  const { state, plan } = openingState(seed, mutate);
  const sim = new DaySim(content, state, plan);
  sim.runUntilDone(20000, makeBot({ slowFactor }));
  return sim;
}

export function newSession(seed = 'test-seed', store = new MemoryStore()): GameSession {
  const s = new GameSession(content, store, seed);
  s.state.tutorialDone = true;
  return s;
}

import type { Candidate } from '../../src/domain/customers';
export function cand(id: string, over: Partial<Candidate> = {}): Candidate {
  return {
    id,
    arriveTick: 0,
    segment: 'OFFICE',
    product: 'DR01',
    acceptRoll: 0,
    dineInRoll: 1,
    takeoutRoll: 0,
    substituteRoll: 1,
    ...over,
  };
}

/** 跑到指定條件成立（或超過上限）。 */
export function runUntil(sim: DaySim, pred: (s: DaySim) => boolean, max = 6000, onTick?: (s: DaySim) => void): void {
  let n = 0;
  do {
    onTick?.(sim);
    sim.step();
  } while (!pred(sim) && sim.phase !== 'DONE' && n++ < max);
}
