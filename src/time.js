// Utilities for schedule/time handling

const SCHEDULE_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

function toSql(ms, original) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid scheduled start date: "${original}".`);
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

// Convert a scheduled start to a UTC SQL string (YYYY-MM-DD HH:MM:SS).
//  - ISO with a zone ("2026-12-20T09:00:00.000Z", "2026-12-20T09:00:00+01:00") is an absolute
//    instant and is used as is. This is what the web UI sends.
//  - Local "YYYY-MM-DD HH:MM[:SS]" plus offsetMinutes (Date.getTimezoneOffset semantics:
//    minutes to add to local to reach UTC) is converted with that offset.
//  - Local with no offset is read in the server's timezone.
export function toSqlTime(local, offsetMinutes) {
  if (!local) throw new Error('Missing scheduled start date.');

  const m = String(local).trim().match(SCHEDULE_RE);
  if (!m) throw new Error(`Invalid scheduled start date: "${local}".`);
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number);
  const s = Number(m[6] || 0);
  const zone = m[7];

  // Reject impossible parts (month 13, 31 February, 25:00) instead of letting Date roll over.
  const probe = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d
    || probe.getUTCHours() !== h || probe.getUTCMinutes() !== mi || probe.getUTCSeconds() !== s) {
    throw new Error(`Invalid scheduled start date: "${local}".`);
  }

  if (zone) {
    let zoneMinutes = 0;
    if (zone.toUpperCase() !== 'Z') {
      const sign = zone[0] === '-' ? -1 : 1;
      const digits = zone.slice(1).replace(':', '');
      const zh = Number(digits.slice(0, 2));
      const zm = Number(digits.slice(2));
      if (zh > 23 || zm > 59) throw new Error(`Invalid scheduled start date: "${local}".`);
      zoneMinutes = sign * (zh * 60 + zm);
    }
    return toSql(probe.getTime() - zoneMinutes * 60_000, local);
  }

  if (Number.isFinite(offsetMinutes)) {
    return toSql(probe.getTime() + offsetMinutes * 60_000, local);
  }

  const serverDate = new Date(`${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`);
  return toSql(serverDate.getTime(), local);
}
