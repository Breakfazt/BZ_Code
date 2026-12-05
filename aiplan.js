// Decisions for the AI assistant: which size to try, and how well a PC handles it. Pure functions (no Electron), so they can be tested.
// The speed numbers below are the first guess and still need tuning on real PCs.

const TIERS = {
  lite:     { id: 'lite',     name: 'Lite',     model: 'Qwen2.5-Coder 0.5B', size: 0.5 },
  standard: { id: 'standard', name: 'Standard', model: 'Qwen2.5-Coder 1.5B', size: 1.5 },
  better:   { id: 'better',   name: 'Better',   model: 'Qwen2.5-Coder 7B',   size: 7 },
};

// Milliseconds for one suggestion (after warm-up). At or under "great" it feels instant, under "ok" it is fine,
// under "barely" you notice the wait, and above that it is too slow to be useful.
const LIMITS = {
  lite:     { great: 450, ok: 900,  barely: 1800 },
  standard: { great: 450, ok: 900,  barely: 1800 },
  better:   { great: 600, ok: 1100, barely: 1800 },
};
const VERY_QUICK_MS = 300;     // Standard this fast means Better is worth looking at
const BETTER_FACTOR = size => TIERS.better.size / size;
const MIN_RAM_BETTER_GB = 12;  // total memory needed before Better is even offered

function judge(tier, ms) {
  const l = LIMITS[tier];
  if (!l || !Number.isFinite(ms)) return 'no';
  if (ms <= l.great) return 'great';
  if (ms <= l.ok) return 'ok';
  if (ms <= l.barely) return 'barely';
  return 'no';
}

// Quick look at the computer before anything is downloaded. { ok, reason }
function precheck({ platform, arch, totalGB, freeDiskGB }) {
  if (platform !== 'win32' || arch !== 'x64') return { ok: false, reason: 'The AI assistant needs 64-bit Windows.' };
  if (totalGB < 4) return { ok: false, reason: `This computer has about ${totalGB.toFixed(1)} GB of memory. The AI assistant needs at least 4 GB.` };
  if (freeDiskGB !== null && freeDiskGB < 3) return { ok: false, reason: `There is only ${freeDiskGB.toFixed(1)} GB of free disk space. The AI assistant needs about 3 GB free to install and test.` };
  return { ok: true };
}

// After Standard ran, is Better worth offering? Better is about 5 times bigger, so the time is estimated from Standard's.
function betterWorthOffering(standardMs, totalGB) {
  if (standardMs > VERY_QUICK_MS) return { offer: false };
  if (totalGB < MIN_RAM_BETTER_GB) return { offer: false };
  const estimate = standardMs * BETTER_FACTOR(TIERS.standard.size);
  return { offer: judge('better', estimate) !== 'no' && estimate <= LIMITS.better.ok, estimate };
}

module.exports = { MIN_RAM_BETTER_GB, TIERS, LIMITS, VERY_QUICK_MS, judge, precheck, betterWorthOffering };
