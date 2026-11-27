import { describe, it, expect } from 'vitest';
import { encryptCredential, decryptCredential, issueApiKey } from '../src/security.js';
import { envSchema } from '../src/env.js';
import { websiteSchema } from '@blue-lines/shared';
describe('secret boundaries', () => {
    it('issues random API keys and stores only their digest', () => { const a = issueApiKey(); const b = issueApiKey(); expect(a.key).not.toBe(b.key); expect(a.hash).toMatch(/^[a-f0-9]{64}$/); expect(a.hash).not.toContain(a.key); });
    it('authenticates encryption and binds it to a tenant', () => { const key = 'ab'.repeat(32); const value = encryptCredential('secret', key, 'tenant-a'); expect(value).not.toContain('secret'); expect(decryptCredential(value, key, 'tenant-a')).toBe('secret'); expect(() => decryptCredential(value, key, 'tenant-b')).toThrow(); expect(() => decryptCredential(value, 'cd'.repeat(32), 'tenant-a')).toThrow(); });
    it('rejects wildcard CORS origins', () => { expect(envSchema.safeParse({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'x'.repeat(24), CORS_ORIGINS: '*' }).success).toBe(false); });
    it('rejects tenant injection and unsafe URL schemes', () => { expect(websiteSchema.safeParse({ name: 'Test', url: 'https://example.com', organization_id: 'injected' }).success).toBe(false); expect(websiteSchema.safeParse({ name: 'Test', url: 'javascript:alert(1)' }).success).toBe(false); });
});
