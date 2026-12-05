import { widgetEnv, checkWidgetEnv } from './widget/config.js';
import { z } from 'zod';
import { chatEnv, checkChatEnv } from './chat/config.js';
import { knowledgeEnv, checkKnowledgeEnv } from './knowledge/config.js';
import { productionEnv, checkProductionEnv } from './production.js';
export const envSchema = z.object({
    ...productionEnv.shape,
    ...chatEnv.shape,
    ...widgetEnv.shape,
    ...knowledgeEnv.shape,
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    SUPABASE_URL: z.url(), SUPABASE_ANON_KEY: z.string().min(20),
    CORS_ORIGINS: z.string().min(1).transform(v => v.split(',').map(s => s.trim())).refine(v => v.every(s => {
        try {
            return new URL(s).origin === s && !s.includes('*');
        }
        catch {
            return false;
        }
    }), 'Use comma-separated exact origins without trailing slashes'),
    CREDENTIAL_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/).optional()
}).superRefine(checkChatEnv).superRefine(checkKnowledgeEnv).superRefine(checkWidgetEnv).superRefine(checkProductionEnv);
export type Env = z.infer<typeof envSchema>;
export function readEnv() {
    const result = envSchema.safeParse(process.env);
    if (!result.success)
        throw new Error('Invalid environment: ' + result.error.issues.map(i => i.path.join('.') + ': ' + i.message).join('; '));
    return result.data;
}
