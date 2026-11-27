import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueApiKey, encryptCredential, decryptCredential } from '../src/security.ts';
test('API keys have independent entropy and SHA-256 digests',()=>{const a=issueApiKey(),b=issueApiKey();assert.notEqual(a.key,b.key);assert.match(a.hash,/^[0-9a-f]{64}$/);assert.equal(a.key.startsWith(a.prefix),true);});
test('credentials round-trip without exposing plaintext',()=>{const key='ab'.repeat(32);const a=encryptCredential('private-value',key,'org-a');const b=encryptCredential('private-value',key,'org-a');assert.notEqual(a,b);assert.equal(a.includes('private-value'),false);assert.equal(decryptCredential(a,key,'org-a'),'private-value');});
test('tenant swapping and wrong encryption keys fail closed',()=>{const key='ab'.repeat(32);const value=encryptCredential('private-value',key,'org-a');assert.throws(()=>decryptCredential(value,key,'org-b'));assert.throws(()=>decryptCredential(value,'cd'.repeat(32),'org-a'));});
test('modified ciphertext is rejected',()=>{const key='ab'.repeat(32);const parts=encryptCredential('private-value',key,'org-a').split('.');const bytes=Buffer.from(parts[3],'base64');bytes[0]^=1;parts[3]=bytes.toString('base64');assert.throws(()=>decryptCredential(parts.join('.'),key,'org-a'));});
