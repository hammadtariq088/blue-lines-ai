import assert from 'node:assert/strict';
import { test } from 'node:test';
import { utcRange } from '../src/lib/analytics-dates';

test('analytics periods use UTC midnight and inclusive calendar dates', () => {
    const now = new Date('2026-12-17T03:35:00+05:00');
    assert.deepEqual(utcRange(1, now), { from: '2026-12-16', to: '2026-12-16' });
    assert.deepEqual(utcRange(7, now), { from: '2026-12-10', to: '2026-12-16' });
    assert.deepEqual(utcRange(30, new Date('2024-03-01T00:05:00Z')), { from: '2024-02-01', to: '2024-03-01' });
});
