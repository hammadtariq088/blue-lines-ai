export function utcRange(days: number, now = new Date()) {
    const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const first = new Date(last);
    first.setUTCDate(first.getUTCDate() - days + 1);
    return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}
