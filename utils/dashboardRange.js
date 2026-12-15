const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_RANGE_MS = 366 * 2 * 24 * 60 * 60 * 1000;

const PRESETS = new Set([
    'today',
    'yesterday',
    'last7',
    'last30',
    'last3months',
    'last6months',
    'thisYear',
    'custom'
]);

function istParts(date) {
    const shifted = new Date(date.getTime() + IST_OFFSET_MS);
    return {
        y: shifted.getUTCFullYear(),
        m: shifted.getUTCMonth(),
        d: shifted.getUTCDate()
    };
}

function fromIstParts(y, m, d, endOfDay) {
    const utc = Date.UTC(
        y,
        m,
        d,
        endOfDay ? 23 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 999 : 0
    );
    return new Date(utc - IST_OFFSET_MS);
}

function addCalendarDays(y, m, d, delta) {
    const next = new Date(Date.UTC(y, m, d + delta));
    return {
        y: next.getUTCFullYear(),
        m: next.getUTCMonth(),
        d: next.getUTCDate()
    };
}

function startOfIstDay(date) {
    const parts = istParts(date);
    return fromIstParts(parts.y, parts.m, parts.d, false);
}

function endOfIstDay(date) {
    const parts = istParts(date);
    return fromIstParts(parts.y, parts.m, parts.d, true);
}

function shiftDays(date, delta) {
    const parts = istParts(date);
    const next = addCalendarDays(parts.y, parts.m, parts.d, delta);
    return fromIstParts(next.y, next.m, next.d, false);
}

function resolvePreset(preset, from, to, now = new Date()) {
    const today = istParts(now);
    let start;
    let end;

    switch (preset) {
        case 'today':
            start = fromIstParts(today.y, today.m, today.d, false);
            end = fromIstParts(today.y, today.m, today.d, true);
            break;
        case 'yesterday': {
            const yday = addCalendarDays(today.y, today.m, today.d, -1);
            start = fromIstParts(yday.y, yday.m, yday.d, false);
            end = fromIstParts(yday.y, yday.m, yday.d, true);
            break;
        }
        case 'last7':
            start = shiftDays(now, -6);
            end = endOfIstDay(now);
            break;
        case 'last30':
            start = shiftDays(now, -29);
            end = endOfIstDay(now);
            break;
        case 'last3months':
            start = shiftDays(now, -89);
            end = endOfIstDay(now);
            break;
        case 'last6months':
            start = shiftDays(now, -179);
            end = endOfIstDay(now);
            break;
        case 'thisYear':
            start = fromIstParts(today.y, 0, 1, false);
            end = endOfIstDay(now);
            break;
        case 'custom': {
            const fromDate = new Date(from);
            const toDate = new Date(to);
            if (!from || !to || Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
                const error = new Error('Custom range requires valid from and to dates');
                error.status = 400;
                throw error;
            }
            start = startOfIstDay(fromDate);
            end = endOfIstDay(toDate);
            break;
        }
        default: {
            const error = new Error('Invalid date range');
            error.status = 400;
            throw error;
        }
    }

    if (start > end) {
        const error = new Error('Start date must be before end date');
        error.status = 400;
        throw error;
    }
    if (end.getTime() - start.getTime() > MAX_RANGE_MS) {
        const error = new Error('Date range cannot exceed 2 years');
        error.status = 400;
        throw error;
    }

    const duration = end.getTime() - start.getTime();
    const prevEnd = new Date(start.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - duration);
    const days = duration / (24 * 60 * 60 * 1000);
    let granularity = 'day';
    if (days > 120) {
        granularity = 'month';
    } else if (days > 45) {
        granularity = 'week';
    }

    return { preset, start, end, prevStart, prevEnd, granularity };
}

function parseDashboardQuery(query = {}) {
    const preset = query.range || 'last30';
    if (!PRESETS.has(preset)) {
        const error = new Error('Invalid date range');
        error.status = 400;
        throw error;
    }
    const window = resolvePreset(preset, query.from, query.to);
    const page = Math.min(1000, Math.max(1, parseInt(query.page, 10) || 1));
    const limit = Math.min(20, Math.max(1, parseInt(query.limit, 10) || 8));
    const lowStock = Math.min(50, Math.max(1, parseInt(query.lowStock, 10) || 5));
    return { ...window, page, limit, lowStock };
}

function growthPercent(current, previous) {
    const currentValue = Number(current) || 0;
    const previousValue = Number(previous) || 0;
    if (previousValue === 0) {
        return currentValue === 0 ? 0 : null;
    }
    return Number((((currentValue - previousValue) / previousValue) * 100).toFixed(1));
}

function labelFor(date, granularity) {
    const shifted = new Date(new Date(date).getTime() + IST_OFFSET_MS);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    if (granularity === 'month') {
        return `${y}-${m}`;
    }
    if (granularity === 'week') {
        const day = shifted.getUTCDay();
        const diff = (day + 6) % 7;
        const monday = new Date(shifted.getTime() - diff * 24 * 60 * 60 * 1000);
        const yy = monday.getUTCFullYear();
        const mm = String(monday.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(monday.getUTCDate()).padStart(2, '0');
        return `${yy}-${mm}-${dd}`;
    }
    return `${y}-${m}-${d}`;
}

function fillSeries(start, end, granularity, rows) {
    const map = new Map((rows || []).map((row) => [row.label, row]));
    const points = [];
    let cursor = new Date(start);
    let guard = 0;
    while (cursor.getTime() <= end.getTime() && guard < 400) {
        const label = labelFor(cursor, granularity);
        const row = map.get(label);
        if (!points.length || points[points.length - 1].label !== label) {
            points.push({
                label,
                revenue: row?.revenue || 0,
                orders: row?.orders || 0
            });
        }
        if (granularity === 'month') {
            const parts = istParts(cursor);
            const nextMonth = new Date(Date.UTC(parts.y, parts.m + 1, 1));
            cursor = fromIstParts(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth(), 1, false);
        } else if (granularity === 'week') {
            cursor = new Date(cursor.getTime() + 7 * 24 * 60 * 60 * 1000);
        } else {
            cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
        }
        guard += 1;
    }
    return points;
}

module.exports = {
    PRESETS,
    parseDashboardQuery,
    resolvePreset,
    growthPercent,
    labelFor,
    fillSeries
};
