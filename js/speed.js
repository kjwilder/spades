// Computer speed: a percentage of the way from normal (0) to fast (100) pacing.

export const NORMAL_DELAYS = { ai: 600, trick: 1100 };
export const FAST_DELAYS = { ai: 250, trick: 600 };
export const SPEED_STEP = 10;

// Turns a saved speed setting into a 0-100 percentage in 10% steps. Settings saved before the
// slider held a name: 'fast' keeps the old fast pacing, and 'slow' (no longer offered) becomes normal.
export function speedPercent(saved) {
  if (saved === 'fast') return 100;
  const n = Number(saved);
  if (saved === null || saved === '' || typeof saved === 'boolean' || !Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n / SPEED_STEP) * SPEED_STEP));
}

// Delays in milliseconds before a computer bid or play (ai) and before a finished trick is
// collected (trick), interpolated between the normal and fast pacing.
export function speedDelays(saved) {
  const t = speedPercent(saved) / 100;
  const mix = (a, b) => Math.round(a + (b - a) * t);
  return { ai: mix(NORMAL_DELAYS.ai, FAST_DELAYS.ai), trick: mix(NORMAL_DELAYS.trick, FAST_DELAYS.trick) };
}

export const speedLabel = (pct) => (pct === 0 ? 'Normal' : pct === 100 ? 'Fast' : `${pct}% faster`);
