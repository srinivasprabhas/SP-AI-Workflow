const BASE_FEE = 4
const PER_ITEM = 1

export function shippingFee(itemCount) {
  return itemCount === 0 ? 0 : BASE_FEE + PER_ITEM * itemCount
}

export function orderSummary(items) {
  return { count: items.length, shipping: shippingFee(items.length) }
}
