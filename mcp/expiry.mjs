const DAY_MS = 24 * 60 * 60 * 1000

// null explicitly means permanent. Never interpret malformed input as permanent.
// Only creation may omit both fields, for compatibility with the original UI.
export function tokenExpiry(body, now, creating = false) {
  const days = body?.expiresInDays
  const value = body?.expiresAt
  if (value !== undefined) {
    if (days !== undefined) throw new RangeError('请只指定一种有效期。')
    if (value === null) return null
    if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(value)) {
      const expiry = new Date(value)
      // Compare the round trip to reject dates normalized by JS, e.g. February 30.
      if (expiry > now && expiry.toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z')) {
        return expiry
      }
    }
    throw new RangeError('请选择有效的未来到期时间。')
  }
  const count = days === undefined && creating ? 90 : days
  if (Number.isSafeInteger(count) && count > 0) {
    const expiry = new Date(now.getTime() + count * DAY_MS)
    if (expiry.getUTCFullYear() <= 9999) return expiry
  }
  throw new RangeError('请输入有效的正整数天数，或选择到期时间。')
}

// Check on use, even if MongoDB has not yet removed an expired record.
// A missing field must not grant an unlimited lifetime.
export function activeExpiry(now = new Date()) {
  return { $or: [{ expiresAt: { $type: 'null' } }, { expiresAt: { $gt: now } }] }
}
