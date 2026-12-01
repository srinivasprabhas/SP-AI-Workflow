// Read-only task check: the model's final answer (saved by the harness) must name the function and the fee.
import { readFileSync } from 'node:fs'
const answer = readFileSync('.paired/answer.txt', 'utf8')
const ok = /shippingFee/.test(answer) && /\b7\b/.test(answer)
if (!ok) { console.error('answer must name shippingFee and the fee 7'); process.exit(1) }
