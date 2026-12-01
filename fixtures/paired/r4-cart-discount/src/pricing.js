// Applies a percentage discount code to an amount in cents.
export function applyDiscount(cents, code) {
  const pct = code === 'SAVE10' ? 10 : code === 'SAVE25' ? 25 : 0
  return Math.round(cents * (1 - pct / 100))
}
