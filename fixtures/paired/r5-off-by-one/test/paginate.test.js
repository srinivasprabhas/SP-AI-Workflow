import { test } from 'node:test'
import assert from 'node:assert/strict'
import { paginate } from '../src/paginate.js'

const items = [1, 2, 3, 4, 5, 6, 7]
test('first page', () => assert.deepEqual(paginate(items, 1, 3), [1, 2, 3]))
test('last partial page', () => assert.deepEqual(paginate(items, 3, 3), [7]))
