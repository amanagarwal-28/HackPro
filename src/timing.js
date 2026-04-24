const MIN = 60_000;

function randRange(lo, hi) {
  return lo + Math.random() * (hi - lo);
}

function jitter(center, spreadPct = 0.2) {
  const r = (Math.random() + Math.random() + Math.random()) / 3;
  return center * (1 + (r - 0.5) * 2 * spreadPct);
}

export function computeDelay({
  linesOfCode,
  kind,
  commitIndex,
  fatigueBucketSize,
  speedMultiplier = 1,
}) {
  let base;

  if (kind === 'add' && linesOfCode >= 40) {
    base = randRange(2 * MIN, 5 * MIN);
  } else if (linesOfCode < 10) {
    base = randRange(1 * MIN, 2 * MIN);
  } else {
    const t = Math.min(1, (linesOfCode - 10) / 50);
    base = 1.5 * MIN + t * (4 * MIN - 1.5 * MIN);
  }

  base = jitter(base, 0.2);

  let coffee = 0;
  if (commitIndex > 0 && commitIndex % fatigueBucketSize === 0) {
    coffee = randRange(15 * MIN, 30 * MIN);
  }

  const total = (base + coffee) * speedMultiplier;
  return { delay: Math.round(total), isBreak: coffee > 0 };
}

export function nextFatigueBucket() {
  return 4 + Math.floor(Math.random() * 4);
}
