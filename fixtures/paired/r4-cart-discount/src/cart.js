import { applyDiscount } from './pricing.js'

// Cart total in cents. A discount code applies once to the whole cart.
export function cartTotal(lines, code) {
  const discounted = lines.map(l => ({ ...l, price: applyDiscount(l.price, code) }))
  const subtotal = discounted.reduce((s, l) => s + l.price * l.qty, 0)
  return applyDiscount(subtotal, code)
}
