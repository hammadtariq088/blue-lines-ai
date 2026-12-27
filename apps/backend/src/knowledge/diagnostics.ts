import OpenAI from 'openai';
import { chatQuotaError } from '../chat/quota.js';
import { envSchema } from '../env.js';
import { HttpError } from '../http-error.js';

type Stage = 'arguments' | 'environment' | 'enablement' | 'database-dimensions' | 'job-claim' | 'job-lease' |
    'crawl' | 'attachment' | 'extract' | 'chunk' | 'quota' | 'embed' | 'usage-finalize' | 'persist' | 'job-failure-record' | 'cleanup';
const messages = {
    INVALID_ARGUMENT: 'Pass exactly one queued job UUID or --cleanup.',
    ENV_INVALID: 'Check the listed backend environment fields against .env.example. Comment out unused blank optional settings.',
    DEVELOPMENT_REQUIRED: 'Run this command only with NODE_ENV=development and a designated development project.',
    KNOWLEDGE_DISABLED: 'Configure the development RPC key and set KNOWLEDGE_ENABLED=true.',
    INGESTION_DISABLED: 'Enable KNOWLEDGE_INGESTION_ENABLED only on the approved development environment.',
    CRAWL_DISABLED: 'For approved website sources, enable crawling for this environment and configure KNOWLEDGE_CRAWL_CONTACT.',
    SOURCE_URL_MISSING: 'Edit the knowledge source and queue a job with an approved HTTPS URL.',
    JOB_NOT_FOUND: 'Check the project and queued job ID. The job may have been replaced or removed.',
    JOB_NOT_PENDING: 'Refresh the source status. Let an active run finish, or queue a new job when appropriate.',
    JOB_LEASE_LOST: 'Refresh the source status. The job may have been cancelled, replaced, or its lease expired.',
    JOB_RESPONSE_INVALID: 'Check that the Supabase project has the current knowledge migration and source configuration.',
    RPC_PERMISSION: 'Verify the backend RPC credential, its grants, and the queued job owner’s current website permissions.',
    RPC_SCHEMA: 'Verify the knowledge migrations and RPC signatures on the designated Supabase project.',
    RPC_INPUT: 'Verify the source and chatbot configuration against the deployed knowledge migration.',
    RPC_UNAVAILABLE: 'Check Supabase connectivity and service health, then refresh the job status before rerunning.',
    QUOTA_DENIED: 'Check chatbot and spending limits and the embedding rate limit. Wait for the applicable window before queueing again.',
    QUOTA_CHATBOT_BUDGET: 'This request exceeds the chatbot’s remaining daily token budget. Check its reservations and the UTC reset.',
    QUOTA_EMBEDDING_RATE: 'This chatbot has reached 12 embedding reservations in the last minute. Check the rate window before queueing again.',
    QUOTA_RESPONSE_INVALID: 'Verify the reservation RPC and migration before running any more embedding requests.',
    DNS_FAILED: 'Check DNS resolution from the worker host.',
    HTTPS_FAILED: 'Check outbound HTTPS connectivity from the worker host.',
    TLS_FAILED: 'Check the HTTPS certificate and trust chain. Keep TLS verification enabled.',
    REQUEST_TIMEOUT: 'Check upstream reachability and response times. Inspect job status before running it again.',
    JOB_CANCELLED: 'The worker was interrupted. Refresh the source status before queueing another job.',
    JOB_TIMEOUT: 'The indexing run exceeded its deadline. Check upstream latency and try a smaller approved source.',
    CRAWL_URL_REJECTED: 'Use a valid HTTPS URL on the registered website, without credentials, a query, or an alternate port.',
    CRAWL_PATH_RESTRICTED: 'Choose a public content path outside restricted areas.',
    CRAWL_DNS_RESTRICTED: 'The target must resolve only to approved public IPv4 addresses. Check DNS with the site owner.',
    CRAWL_ROBOTS_DENIED: 'Choose content permitted by the site’s robots rules or use an authorized upload.',
    CRAWL_ROBOTS_UNVERIFIED: 'Ask the site owner to verify the public robots.txt response and crawl policy.',
    CRAWL_ROBOTS_LIMIT: 'The robots policy or crawl delay exceeds worker limits. Use an authorized upload if appropriate.',
    CRAWL_REDIRECT: 'Use the canonical approved HTTPS URL and check the site’s same-host redirect chain.',
    CRAWL_HTTP_STATUS: 'Verify the approved public URL is reachable without login and permits this crawler.',
    CRAWL_RESPONSE_UNSUPPORTED: 'Use supported HTML or uncompressed XML within the response size limit.',
    CRAWL_SITEMAP_UNSUPPORTED: 'Provide a supported XML sitemap without external entities.',
    CRAWL_NO_CONTENT: 'Check content restrictions, response type, and available page text, or use an authorized upload.',
    ATTACHMENT_UNAVAILABLE: 'Check that the private upload completed, then refresh or replace the source.',
    ATTACHMENT_SCOPE: 'Check the source and attachment association. Replace a missing or inconsistent upload.',
    EXTRACTION_FAILED: 'Verify the PDF/TXT file and the configured extraction tools. Image-only PDFs may contain no extractable text.',
    CHUNK_INVALID: 'Check the source text and chunk-size and overlap settings.',
    OPENAI_AUTH: 'Verify the server-side OpenAI key and project permissions.',
    OPENAI_MODEL: 'Verify that the configured embedding model is available to the project and supports 1536 dimensions.',
    OPENAI_REQUEST: 'Check the embedding model configuration and request limits.',
    OPENAI_QUOTA: 'Check OpenAI project billing and quota before queueing another run.',
    OPENAI_RATE_LIMIT: 'Check the OpenAI rate limits and wait for the applicable window before queueing again.',
    OPENAI_UNAVAILABLE: 'Check OpenAI service health and network connectivity. Review usage before queueing another run.',
    EMBEDDING_DIMENSIONS: 'Configure a model that returns 1536-dimensional vectors.',
    EMBEDDING_RESPONSE: 'The embedding result was incomplete or invalid. Check the configured model before queueing another run.',
    DATABASE_DIMENSIONS: 'Verify the Supabase migration and the 1536-dimensional pgvector column.',
    WEBSITE_CHANGED: 'Verify the registered website URL and queue a fresh approved indexing job.',
    INDEX_PERSISTENCE: 'Check database constraints and migration compatibility. Inspect job status before rerunning.',
    USAGE_FINALIZE_FAILED: 'Inspect development usage records. The reservation may still be charged.',
    JOB_STATUS_WRITE_FAILED: 'Refresh job status before rerunning. An active lease may need to expire.',
    CLEANUP_FAILED: 'Check private storage and RPC permissions. Inspect the cleanup queue before rerunning.',
    UNEXPECTED: 'Check the development setup for the listed stage. Inspect job status before rerunning.',
} as const;
type Code = keyof typeof messages;

const rpcCodes = new Set(['42501','P0002','55P03','54000','22023','22000','22P02','23000','23502','23503','23505','23514',
    '40001','40P01','57014','42P01','42702','42703','42883','PGRST000','PGRST001','PGRST002','PGRST003','PGRST202','PGRST204',
    'PGRST301','PGRST302','PGRST303']);
const networkCodes = new Set(['ENOTFOUND','EAI_AGAIN','ENODATA','ECONNREFUSED','ECONNRESET','EPIPE','ENETUNREACH','EHOSTUNREACH',
    'ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET',
    'CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_SSL_WRONG_VERSION_NUMBER']);
const openaiCodes = new Set(['invalid_api_key','model_not_found','insufficient_quota','rate_limit_exceeded',
    'billing_hard_limit_reached','context_length_exceeded','unsupported_value']);
const quotaCodes = new Map<unknown, Code>([
    ['ai_chat_daily_tokens', 'QUOTA_CHATBOT_BUDGET'],
    ['ai_knowledge_daily_tokens', 'QUOTA_CHATBOT_BUDGET'],
    ['ai_catalog_daily_tokens', 'QUOTA_CHATBOT_BUDGET'],
    ['ai_chatbot_monthly_usd', 'QUOTA_DENIED'],
    ['ai_emergency_monthly_usd', 'QUOTA_DENIED'],
    ['ai_policy_missing', 'QUOTA_DENIED'],
    ['knowledge_chatbot_budget_exhausted', 'QUOTA_CHATBOT_BUDGET'],
    ['knowledge_embedding_rate_exhausted', 'QUOTA_EMBEDDING_RATE'],
]);

export class KnowledgeDiagnostic extends Error {
    constructor(readonly stage: Stage, readonly code: Code, readonly upstream?: string,
        readonly status?: number, readonly fields: readonly string[] = [], readonly requestedTokens?: number,
        readonly quotaError?: HttpError) {
        const retry = quotaError?.details?.retryAt;
        super(quotaError ? [quotaError.details?.code, quotaError.message, retry && 'Retry after ' + retry].filter(Boolean).join(' ') : messages[code]);
    }
}

function property(error: unknown, field: 'cause' | 'code' | 'name' | 'message' | 'details') {
    return typeof error === 'object' && error !== null ? Reflect.get(error, field) : undefined;
}

function network(error: unknown): { code: Code; upstream?: string } | undefined {
    for (let depth = 0; error && depth < 5; depth++, error = property(error, 'cause')) {
        const code = property(error, 'code');
        if (property(error, 'name') === 'TimeoutError' || error instanceof OpenAI.APIConnectionTimeoutError) return { code: 'REQUEST_TIMEOUT' };
        if (typeof code !== 'string' || !networkCodes.has(code)) continue;
        if (['ENOTFOUND','EAI_AGAIN','ENODATA'].includes(code)) return { code: 'DNS_FAILED', upstream: code };
        if (/TIMEOUT|TIMEDOUT/.test(code)) return { code: 'REQUEST_TIMEOUT', upstream: code };
        if (/TLS|SSL|CERT|ISSUER|SIGNATURE/.test(code)) return { code: 'TLS_FAILED', upstream: code };
        return { code: 'HTTPS_FAILED', upstream: code };
    }
}

export class KnowledgeRpcFailure extends HttpError {
    readonly upstream?: string;
    readonly websiteChanged: boolean;
    readonly quotaCode?: Code;
    readonly quotaError?: HttpError;
    readonly transport?: { code: Code; upstream?: string };
    constructor(status: number, message: string, error: unknown, readonly remoteStatus?: number) {
        super(status, message);
        const raw = property(error, 'code');
        this.upstream = typeof raw === 'string' && rpcCodes.has(raw) ? raw : undefined;
        this.websiteChanged = this.upstream === '55P03' && property(error, 'message') === 'knowledge_website_changed';
        if (this.upstream === '54000') {
            const message = property(error, 'message');
            const details = property(error, 'details');
            this.quotaCode = quotaCodes.get(message) ?? 'QUOTA_DENIED';
            if (quotaCodes.has(message)) {
                this.quotaError = chatQuotaError(typeof message === 'string' ? message : undefined,
                    typeof details === 'string' ? details : undefined);
            }
        }
        this.transport = network(error);
    }
}

export function diagnose(stage: Stage, error: unknown, requestedTokens?: number): KnowledgeDiagnostic {
    if (stage === 'quota' && error instanceof HttpError && typeof error.details?.code === 'string') {
        const code = quotaCodes.get(error.details.code) ?? 'QUOTA_DENIED';
        return new KnowledgeDiagnostic(stage, code, '54000', error.status, [], requestedTokens, error);
    }
    if (error instanceof KnowledgeDiagnostic) return error;
    if (error instanceof KnowledgeRpcFailure) {
        const upstream = error.upstream;
        const code = stage === 'usage-finalize' ? 'USAGE_FINALIZE_FAILED'
            : stage === 'job-failure-record' ? 'JOB_STATUS_WRITE_FAILED'
            : error.websiteChanged ? 'WEBSITE_CHANGED'
            : error.remoteStatus === 401 || error.remoteStatus === 403 ? 'RPC_PERMISSION'
            : ['42501','PGRST301','PGRST302','PGRST303'].includes(upstream ?? '') ? 'RPC_PERMISSION'
            : ['42P01','42702','42703','42883','PGRST202','PGRST204'].includes(upstream ?? '') ? 'RPC_SCHEMA'
            : stage === 'job-claim' && upstream === 'P0002' ? 'JOB_NOT_FOUND'
            : stage === 'job-claim' && upstream === '55P03' ? 'JOB_NOT_PENDING'
            : ['job-lease','quota','persist'].includes(stage) && ['P0002','55P03'].includes(upstream ?? '') ? 'JOB_LEASE_LOST'
            : stage === 'quota' && error.quotaCode ? error.quotaCode
            : upstream === '22023' ? 'RPC_INPUT'
            : error.transport?.code ?? (stage === 'persist' ? 'INDEX_PERSISTENCE' : 'RPC_UNAVAILABLE');
        return new KnowledgeDiagnostic(stage, code, upstream ?? error.transport?.upstream, error.remoteStatus,
            [], stage === 'quota' && error.quotaCode ? requestedTokens : undefined, stage === 'quota' ? error.quotaError : undefined);
    }
    if (stage === 'embed' && error instanceof OpenAI.APIError) {
        const upstream = typeof error.code === 'string' && openaiCodes.has(error.code) ? error.code : undefined;
        const status = error.status;
        const transport = network(error);
        const code = status === 401 || status === 403 ? 'OPENAI_AUTH'
            : status === 400 && error.param === 'dimensions' ? 'EMBEDDING_DIMENSIONS'
            : status === 404 || upstream === 'model_not_found' ? 'OPENAI_MODEL'
            : upstream === 'insufficient_quota' || upstream === 'billing_hard_limit_reached' ? 'OPENAI_QUOTA'
            : status === 429 ? 'OPENAI_RATE_LIMIT'
            : status === 400 || status === 422 ? 'OPENAI_REQUEST' : transport?.code ?? 'OPENAI_UNAVAILABLE';
        return new KnowledgeDiagnostic(stage, code, upstream ?? transport?.upstream, status);
    }
    const transport = network(error);
    if (transport) return new KnowledgeDiagnostic(stage, transport.code, transport.upstream);
    const fallback = {
        'job-claim': 'RPC_UNAVAILABLE', 'job-lease': 'RPC_UNAVAILABLE', quota: 'RPC_UNAVAILABLE',
        persist: 'INDEX_PERSISTENCE', crawl: 'HTTPS_FAILED', attachment: 'ATTACHMENT_UNAVAILABLE',
        extract: 'EXTRACTION_FAILED', chunk: 'CHUNK_INVALID', embed: 'EMBEDDING_RESPONSE',
        'usage-finalize': 'USAGE_FINALIZE_FAILED', 'job-failure-record': 'JOB_STATUS_WRITE_FAILED', cleanup: 'CLEANUP_FAILED',
    } as const;
    return new KnowledgeDiagnostic(stage, fallback[stage as keyof typeof fallback] ?? 'UNEXPECTED');
}

export function isRetryableKnowledgeError(error: KnowledgeDiagnostic) {
    return ['DNS_FAILED', 'HTTPS_FAILED', 'REQUEST_TIMEOUT', 'JOB_TIMEOUT', 'JOB_CANCELLED', 'RPC_UNAVAILABLE',
        'QUOTA_EMBEDDING_RATE', 'OPENAI_RATE_LIMIT', 'OPENAI_UNAVAILABLE'].includes(error.code)
        || (error.stage === 'crawl' && error.status !== undefined && (error.status === 429 || error.status >= 500));
}

export async function atStage<T>(stage: Stage, work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) { throw diagnose(stage, error); }
}

export function formatKnowledgeDiagnostic(error: unknown, warning = false) {
    const diagnostic = diagnose('arguments', error);
    const requested = diagnostic.requestedTokens;
    const safe = [
        diagnostic.upstream && (rpcCodes.has(diagnostic.upstream) || networkCodes.has(diagnostic.upstream) ||
            openaiCodes.has(diagnostic.upstream)) ? `upstream=${diagnostic.upstream}` : '',
        Number.isInteger(diagnostic.status) && diagnostic.status! >= 100 && diagnostic.status! <= 599 ? `http=${diagnostic.status}` : '',
        requested !== undefined && Number.isSafeInteger(requested) && requested > 0 && requested <= 250_000
            ? `requested_tokens=${requested}` : '',
        diagnostic.fields.length ? `fields=${diagnostic.fields.filter(field => Object.hasOwn(envSchema.shape, field)).join(',')}` : '',
    ].filter(Boolean);
    return `Knowledge ${warning ? 'warning' : 'failed'} [${diagnostic.stage}/${diagnostic.code}${safe.length ? ' ' + safe.join(' ') : ''}] ${messages[diagnostic.code]}`;
}

export function readKnowledgeCommandEnv(values: NodeJS.ProcessEnv, cleanup: boolean, production = false) {
    if (!production && (values.NODE_ENV === 'production' || values.NODE_ENV === 'test')) {
        throw new KnowledgeDiagnostic('enablement', 'DEVELOPMENT_REQUIRED');
    }
    const result = envSchema.safeParse(values);
    if (!result.success) {
        const fields = new Set(result.error.issues.map(issue => String(issue.path[0] ?? '')));
        if (fields.has('KNOWLEDGE_ENABLED') && values.KNOWLEDGE_ENABLED === 'true' && !values.SUPABASE_CHAT_RPC_SERVICE_KEY) {
            fields.add('SUPABASE_CHAT_RPC_SERVICE_KEY');
        }
        if (fields.has('KNOWLEDGE_ENABLED') && (values.KNOWLEDGE_INGESTION_ENABLED === 'true' || values.KNOWLEDGE_RAG_ENABLED === 'true')) {
            if (values.INTERNAL_CHAT_ENABLED !== 'true') fields.add('INTERNAL_CHAT_ENABLED');
            if (!values.OPENAI_EMBEDDING_USD_PER_MILLION) fields.add('OPENAI_EMBEDDING_USD_PER_MILLION');
        }
        if (fields.has('KNOWLEDGE_CRAWL_ENABLED') && values.KNOWLEDGE_CRAWL_ENABLED === 'true') {
            if (!values.KNOWLEDGE_CRAWL_CONTACT) fields.add('KNOWLEDGE_CRAWL_CONTACT');
            if (values.KNOWLEDGE_INGESTION_ENABLED !== 'true') fields.add('KNOWLEDGE_INGESTION_ENABLED');
        }
        throw new KnowledgeDiagnostic('environment', 'ENV_INVALID', undefined, undefined, [...fields].sort());
    }
    const env = result.data;
    if (production) {
        if (env.NODE_ENV !== 'production' || !env.SUPABASE_PRODUCTION_RPC_KEY || env.PRODUCTION_KNOWLEDGE_ENABLED !== 'true') {
            throw new KnowledgeDiagnostic('environment', 'ENV_INVALID', undefined, undefined,
                ['NODE_ENV', 'SUPABASE_PRODUCTION_RPC_KEY', 'PRODUCTION_KNOWLEDGE_ENABLED']);
        }
        if (!cleanup && env.PRODUCTION_INGESTION_ENABLED !== 'true') {
            throw new KnowledgeDiagnostic('environment', 'ENV_INVALID', undefined, undefined, ['PRODUCTION_INGESTION_ENABLED']);
        }
        if (!cleanup) {
            const fields = ['OPENAI_API_KEY', 'OPENAI_EMBEDDING_MODEL',
                'OPENAI_EMBEDDING_USD_PER_MILLION'] as const;
            const missing = fields.filter(key => env[key] === undefined);
            if (missing.length) throw new KnowledgeDiagnostic('environment', 'ENV_INVALID', undefined, undefined, missing);
        }
        return env;
    }
    if (env.NODE_ENV !== 'development') throw new KnowledgeDiagnostic('enablement', 'DEVELOPMENT_REQUIRED');
    if (env.KNOWLEDGE_ENABLED !== 'true') throw new KnowledgeDiagnostic('enablement', 'KNOWLEDGE_DISABLED');
    if (!cleanup && env.KNOWLEDGE_INGESTION_ENABLED !== 'true') throw new KnowledgeDiagnostic('enablement', 'INGESTION_DISABLED');
    return env;
}
