// [column, lane, native trap group, recovery seconds]. Keep this order stable:
// the level builder, referee, aiming UI and cooldown snapshots share it.
export const LOST_CITY_TRAPS = [
  ...Array.from({ length: 5 }, (_, lane) => [8, lane, 'flame', 7.5]),
  [0, 0, 'boulder_forward', 30],
  [0, 4, 'boulder_forward', 30],
  [2, 2, 'boulder_forward', 30],
];

export function isTrapCell(lane, col) {
  return LOST_CITY_TRAPS.some(([x, y]) => col === x && lane === y);
}
