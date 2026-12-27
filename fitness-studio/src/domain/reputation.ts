/** 今日星等 = 1 + 4 × 平均滿意度；次日口碑 = 0.7 舊 + 0.3 今日，四捨五入到 0.1。 */
export function scoreFromSatisfaction(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const avg = values.reduce((s, v) => s + v, 0) / values.length;
  return Math.round((1 + 4 * avg) * 10) / 10;
}

export function nextReputation(old: number, scoreToday: number | null): number {
  if (scoreToday === null) return old;
  return Math.round((0.7 * old + 0.3 * scoreToday) * 10) / 10;
}
