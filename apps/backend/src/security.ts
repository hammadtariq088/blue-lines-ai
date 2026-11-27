import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
export function issueApiKey() { const key = `bla_${randomBytes(32).toString('base64url')}`; return { key, hash: createHash('sha256').update(key).digest('hex'), prefix: key.slice(0, 12) }; }
// Bind ciphertext to its organization to prevent credential swapping across tenants.
export function encryptCredential(value: string, hexKey: string, organizationId: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv);
    cipher.setAAD(Buffer.from(organizationId));
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}
export function decryptCredential(value: string, hexKey: string, organizationId: string) {
    const [version, iv, tag, data] = value.split('.');
    if (version !== 'v1' || !iv || !tag || !data)
        throw new Error('Invalid credential envelope');
    const cipher = createDecipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), Buffer.from(iv, 'base64'));
    cipher.setAAD(Buffer.from(organizationId));
    cipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([cipher.update(Buffer.from(data, 'base64')), cipher.final()]).toString('utf8');
}
