const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function isValidCalendarDate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function extractUtcDate(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dateOnly = ISO_DATE_RE.exec(trimmed);
  if (dateOnly) {
    return isValidCalendarDate(dateOnly[1], dateOnly[2], dateOnly[3]) ? trimmed : null;
  }
  const dateTime = ISO_DATETIME_RE.exec(trimmed);
  if (!dateTime) return null;
  if (!isValidCalendarDate(dateTime[1], dateTime[2], dateTime[3])) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

function normalizeDomain(value) {
  if (typeof value !== 'string') return '未分域';
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : '未分域';
}

function classifyVersion(value) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return 'unknown';
  }
  return value === 1 ? 'first' : 'multi';
}

export function summarizeCards(cards) {
  const list = Array.isArray(cards) ? cards : [];
  let first = 0;
  let multi = 0;
  let unknown = 0;
  const byDomain = new Map();

  for (const card of list) {
    if (!card || typeof card !== 'object' || Array.isArray(card)) continue;
    const bucket = classifyVersion(card.version);
    if (bucket === 'first') first += 1;
    else if (bucket === 'multi') multi += 1;
    else unknown += 1;

    const domain = normalizeDomain(card.domain);
    let entry = byDomain.get(domain);
    if (!entry) {
      entry = { domain, total: 0, first: 0, multi: 0, unknown: 0, latest: null };
      byDomain.set(domain, entry);
    }
    entry.total += 1;
    entry[bucket] += 1;

    const utcDate = extractUtcDate(card.updated_at);
    if (utcDate && (!entry.latest || utcDate > entry.latest)) {
      entry.latest = utcDate;
    }
  }

  const domains = Array.from(byDomain.values()).sort((a, b) => {
    if (a.total !== b.total) return b.total - a.total;
    if (a.domain < b.domain) return -1;
    if (a.domain > b.domain) return 1;
    return 0;
  });

  return { first, multi, unknown, domains };
}
