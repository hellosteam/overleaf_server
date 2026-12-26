import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tokenExpiry } from '../mcp/expiry.mjs'

const now = new Date('2027-12-01T12:00:00.000Z')

test('only creation defaults to 90 days, counted from the request time', () => {
  assert.equal(tokenExpiry({}, now, true).toISOString(), '2028-02-29T12:00:00.000Z')
  assert.throws(() => tokenExpiry({}, now), RangeError)
  for (const days of [1, 7, 17, 30, 90, 365, 3700]) {
    const expiry = tokenExpiry({ expiresInDays: days }, now)
    assert.equal(expiry - now, days * 86400000)
  }
})

test('accept a future UTC date or explicitly request no expiration', () => {
  assert.equal(tokenExpiry({ expiresAt: null }, now), null)
  assert.equal(tokenExpiry({ expiresAt: '2028-02-29T10:05:00Z' }, now).toISOString(), '2028-02-29T10:05:00.000Z')
  const instant = '2027-12-01T12:00:00.001Z'
  assert.equal(tokenExpiry({ expiresAt: instant }, now).toISOString(), instant)
})

test('reject invalid dates, conflicting fields and unrepresentable durations', () => {
  for (const expiresAt of [
    '', false, 0, {}, [], '2029-02-29T00:00:00.000Z', '2028-01-01T12:00',
    '2028-01-01T24:00:00.000Z', '2026-03-01T00:00:00Z', now.toISOString(),
  ]) {
    assert.throws(() => tokenExpiry({ expiresAt }, now, true), RangeError)
  }
  for (const expiresInDays of [null, '30', true, 0, -1, 1.5, 3000000, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => tokenExpiry({ expiresInDays }, now, true), RangeError)
  }
  assert.throws(() => tokenExpiry({ expiresInDays: 5, expiresAt: null }, now), RangeError)
})
