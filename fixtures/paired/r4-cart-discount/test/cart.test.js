import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cartTotal } from '../src/cart.js'

const lines = [{ price: 1000, qty: 2 }, { price: 500, qty: 1 }]
test('no code', () => assert.equal(cartTotal(lines, ''), 2500))
test('SAVE10 applies once', () => assert.equal(cartTotal(lines, 'SAVE10'), 2250))
test('SAVE25 applies once', () => assert.equal(cartTotal(lines, 'SAVE25'), 1875))
