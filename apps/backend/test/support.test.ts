import { describe, expect, it } from 'vitest';
import { leadForm, leadSubmission } from '@blue-lines/shared';
import { csvCell } from '../src/support.js';
import { envSchema } from '../src/env.js';

describe('support validation', () => {
    it('quotes formula-like fields, including whitespace-prefixed formulas and multiline CSV', () => {
        expect(csvCell('  =SUM(1,2)')).toBe('"\'  =SUM(1,2)"');
        expect(csvCell('+923000000000')).toBe('"\'+923000000000"');
        expect(csvCell('Visitor "name",\nexample')).toBe('"Visitor ""name"",\nexample"');
        expect(csvCell('ordinary@example.invalid')).toBe('"ordinary@example.invalid"');
    });
    it('rejects invalid contact fields, unknown fields and duplicate form fields', () => {
        const requestId = '11111111-1111-4111-8111-111111111111';
        const revision = '22222222-2222-4222-8222-222222222222';
        expect(leadSubmission.safeParse({ requestId, revision, consent: true, fields: { email: 'no' } }).success).toBe(false);
        expect(leadSubmission.safeParse({ requestId, revision, consent: true, fields: { unknown: 'no' } }).success).toBe(false);
        expect(leadSubmission.safeParse({ requestId, revision, consent: true, fields: { website: 'javascript:alert(1)' } }).success).toBe(false);
        const field = { key: 'email', label: 'Email', required: true };
        expect(leadForm.safeParse({ enabled: true, gradual: true, disclosure: 'Contact consent', fields: [field, field] }).success).toBe(false);
    });
    it('keeps production support dependent on its parent production gates', () => {
        const env = { NODE_ENV: 'production', SUPABASE_URL: 'https://db.example.invalid',
            SUPABASE_ANON_KEY: 'fixture-public-api-key', CORS_ORIGINS: 'https://dashboard.example.invalid' };
        const parsed = envSchema.safeParse({ ...env, PRODUCTION_WIDGET_SUPPORT_ENABLED: 'true' });
        expect(parsed.success).toBe(false);
        if (!parsed.success) expect(parsed.error.issues.some(issue => issue.path[0] === 'PRODUCTION_WIDGET_SUPPORT_ENABLED')).toBe(true);
        expect(envSchema.safeParse({ ...env, SUPPORT_WORKSPACE_ENABLED: 'true' }).success).toBe(true);
    });
});
