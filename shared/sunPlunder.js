export const IDOL_HP = 600;
export const IDOL_SECONDS = 12;
export const IDOL_CAP = 100;
export const FLIGHT_SECONDS = .52;
export const FADE_SECONDS = 1;

// A completed cast can be present in several snapshots, including a resync.
export function validIdol(frame) {
  const { seq, lane, col, hp, stored, age, ended } = frame ?? {};
  if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isInteger(lane) || lane < 0 || lane > 4 ||
      !Number.isInteger(col) || col < 4 || col > 8 || !Number.isFinite(hp) || hp < 0 || hp > IDOL_HP ||
      !Number.isInteger(stored) || stored < 0 || stored > IDOL_CAP || !Number.isFinite(age) || age < 0) return false;
  if (ended == null) return hp > 0 && age < IDOL_SECONDS;
  return Number.isFinite(ended) && ended >= 0 && ended <= age &&
    (hp === 0 || age - ended + 1e-8 >= IDOL_SECONDS);
}

export function readIdol(frame, at) {
  if (!Number.isFinite(at) || !validIdol(frame) || frame.ended >= FADE_SECONDS) return null;
  const { lane, col, hp, stored, age, ended } = frame;
  const flights = [];
  if (Array.isArray(frame.flights)) {
    for (const f of frame.flights.slice(-20)) {
      if (!Array.isArray(f)) continue;
      const [x, y, elapsed] = f;
      if ([x, y, elapsed].every(Number.isFinite) && Math.abs(x) < 20 && Math.abs(y) < 20 &&
          elapsed >= 0 && elapsed <= age && elapsed < FLIGHT_SECONDS) flights.push({ x, y, start: at - elapsed });
    }
  }
  return { lane, col, hp, stored, start: at - age, end: ended == null ? null : at - ended, flights };
}
