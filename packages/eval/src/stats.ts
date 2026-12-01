// Small, dependency-free statistics for r4 (SPEC §25.4–25.5).

/** Wilson score interval for k successes out of n (95% by default). */
export const wilson = (k: number, n: number, z = 1.96): { p: number; lo: number; hi: number } => {
  if (n === 0) return { p: NaN, lo: 0, hi: 1 }
  const p = k / n
  const d = 1 + (z * z) / n
  const c = p + (z * z) / (2 * n)
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))
  return { p, lo: Math.max(0, (c - m) / d), hi: Math.min(1, (c + m) / d) }
}

const logChoose = (n: number, k: number): number => {
  let s = 0
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i)
  return s
}

/**
 * Exact McNemar test on paired binary outcomes: b = only A passed, c = only B passed.
 * Two-sided p-value from the binomial(b + c, 0.5) distribution of the discordant pairs.
 */
export const mcnemarExact = (b: number, c: number): number => {
  const n = b + c
  if (n === 0) return 1
  const k = Math.min(b, c)
  let tail = 0
  for (let i = 0; i <= k; i++) tail += Math.exp(logChoose(n, i) - n * Math.log(2))
  return Math.min(1, 2 * tail)
}

/** Two-proportion z-test (two-sided), for "is Sonnet's success on this route significantly lower?". */
export const twoProportionP = (k1: number, n1: number, k2: number, n2: number): number => {
  if (!n1 || !n2) return 1
  const p = (k1 + k2) / (n1 + n2)
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2))
  if (se === 0) return 1
  const z = Math.abs(k1 / n1 - k2 / n2) / se
  // Normal tail via the complementary error function approximation (Abramowitz–Stegun 7.1.26).
  const t = 1 / (1 + 0.3275911 * (z / Math.SQRT2))
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-(z * z) / 2)
  return Math.min(1, 1 - erf)
}
