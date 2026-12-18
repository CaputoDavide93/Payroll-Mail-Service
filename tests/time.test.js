import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toSqlTime } from '../src/time.js';

describe('toSqlTime', () => {
  it('converts with client offset correctly', () => {
    // 2024-01-01 09:30 at UTC-5 should become 14:30 UTC
    const out = toSqlTime('2024-01-01 09:30', 300);
    assert.equal(out, '2024-01-01 14:30:00');
  });

  it('rejects invalid input', () => {
    assert.throws(() => toSqlTime('bad-date', 0));
  });

  it('defaults to server timezone when offset missing', () => {
    const out = toSqlTime('2024-01-01 00:00');
    assert.match(out, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  // The web UI sends new Date(value).toISOString(), e.g. "2026-12-20T09:00:00.000Z".
  it('accepts the ISO string the browser sends (Z, milliseconds)', () => {
    assert.equal(toSqlTime('2026-12-20T09:00:00.000Z', -60), '2026-12-20 09:00:00');
    assert.equal(toSqlTime('2026-12-20T09:00:00Z'), '2026-12-20 09:00:00');
    assert.equal(toSqlTime('2026-12-20T09:00Z'), '2026-12-20 09:00:00');
  });

  it('accepts ISO with an offset and converts it to UTC', () => {
    assert.equal(toSqlTime('2026-07-01T09:00:00+01:00'), '2026-07-01 08:00:00');
    assert.equal(toSqlTime('2026-07-01T09:00:00-0500'), '2026-07-01 14:00:00');
  });

  it('still accepts local time with fractional seconds and the client offset', () => {
    assert.equal(toSqlTime('2024-01-01T09:30:15.250', 300), '2024-01-01 14:30:15');
  });

  it('rejects impossible dates and zones instead of rolling them over', () => {
    for (const bad of ['2026-02-31T09:00:00Z', '2026-13-01 09:00', '2026-12-20T25:00:00Z', '2026-12-20T09:00:00+25:00', '2026-12-20T09:00:00Zjunk']) {
      assert.throws(() => toSqlTime(bad, 0), /Invalid scheduled start date/, bad);
    }
  });
});
