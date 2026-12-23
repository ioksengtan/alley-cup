import type { Cell } from './types';

export const cellKey = (c: Cell): string => `${c.x},${c.y}`;
export const sameCell = (a: Cell, b: Cell): boolean => a.x === b.x && a.y === b.y;
export const manhattan = (a: Cell, b: Cell): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

const DIRS: Cell[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

/**
 * 四方向 BFS。回傳不含起點、含終點的路徑；走不到回傳 null。
 * 目標清單任一格可達即可（站點可有多個服務格）。搜尋格數有限，不會無窮迴圈。
 */
export function findPath(
  start: Cell,
  goals: readonly Cell[],
  passable: (c: Cell) => boolean,
  width: number,
  height: number,
): Cell[] | null {
  const goalSet = new Set(goals.map(cellKey));
  if (goalSet.has(cellKey(start))) return [];
  const prev = new Map<string, string | null>();
  const queue: Cell[] = [start];
  prev.set(cellKey(start), null);
  while (queue.length) {
    const cur = queue.shift()!;
    for (const d of DIRS) {
      const n = { x: cur.x + d.x, y: cur.y + d.y };
      if (n.x < 0 || n.y < 0 || n.x >= width || n.y >= height) continue;
      const k = cellKey(n);
      if (prev.has(k)) continue;
      if (!goalSet.has(k) && !passable(n)) continue;
      if (goalSet.has(k) && !passable(n)) continue;
      prev.set(k, cellKey(cur));
      if (goalSet.has(k)) {
        const path: Cell[] = [];
        let at: string | null = k;
        while (at && at !== cellKey(start)) {
          const [x, y] = at.split(',').map(Number) as [number, number];
          path.unshift({ x, y });
          at = prev.get(at) ?? null;
        }
        return path;
      }
      queue.push(n);
    }
  }
  return null;
}
