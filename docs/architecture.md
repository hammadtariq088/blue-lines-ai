# Architecture and security boundaries

The Next.js App Router dashboard uses Supabase SSR cookies for login, registration, confirmation callbacks, refresh, and logout. Proxy refreshes sessions; the protected server layout independently calls getUser before rendering. Backend bearer tokens are verified with Supabase Auth getUser on every request, including revoked/expired-token checks by the auth service. getSession is used in the browser only to obtain the bearer token, never to authorize an API request.

Express creates a request-scoped Supabase client with the public anon key and caller Authorization header. It verifies membership and role before nested organization routes. Every website query filters organization_id and, for individual records, id. PostgreSQL RLS provides an independent enforcement boundary, including direct Supabase REST access. No service-role key is needed by either app.

## Roles

| Role | Scope | Permissions |
| --- | --- | --- |
| platform_admin | Trusted profiles.platform_role column | Read/manage all organizations and websites |
| organization_owner | organization_members row | Read/manage own organization and websites; delete organization |
| organization_admin | organization_members row | Read/update own organization; manage websites |
| support_agent | organization_members row | Read own organization and websites |

Every authenticated user can create an organization through an atomic SQL RPC and becomes its owner. Members cannot mutate memberships or platform_role through the public API. Platform administrators are explicitly privileged across tenants. Assign these roles only through trusted database administration, never through signup metadata. Profiles are self-readable; platform admins may read all profiles. Users may edit only their own display_name directly; there is no profile-edit UI yet.

All 13 tenant tables include organization_id (organizations itself is the tenant root; profiles are user-scoped). Composite foreign keys prevent cross-tenant parent links even for privileged jobs. Future tables have member-scoped read policies where appropriate but no client write permissions. integrations and api_keys deny all authenticated/anonymous access. This is intentional until narrowly scoped server operations are implemented. Subscriptions and usage writes are also reserved for future trusted workers.

The private knowledge-documents storage bucket has no browser policies in Phase 1. Access is denied. No upload UI exists. pgvector is enabled with a nullable 1536-dimensional column and cosine HNSW index; confirm embedding dimensions before implementing ingestion.

API key helpers generate 256-bit random keys and SHA-256 digests. Future issuance must return plaintext once and persist only digest/prefix. AES-256-GCM helpers use fresh nonces, authenticated encryption, tenant-associated data, and a versioned envelope. Never expose these ciphertext rows. Key rotation and secret-manager integration remain deployment responsibilities before these helpers are activated.

## Operations

The API has a public liveness endpoint; it does not claim database readiness. Requests use exact-origin CORS, Helmet headers, a 32 KiB JSON limit, strict Zod payloads, UUID path validation, a 120/minute/IP API limiter, no-store authenticated responses, and centralized sanitized errors with server-generated request IDs. Request bodies and credentials are not logged. CORS is not authentication; non-browser requests remain subject to token and membership checks.

The limiter is process-local. For multiple replicas use a shared limiter store; apply auth endpoint limits in Supabase and edge/WAF limits. Express does not trust proxy headers by default. Configure the exact trusted proxy topology before using a load balancer; do not blindly set trust proxy to true. Supabase REST can bypass Express rate limits, so configure platform-level quotas and abuse controls for public signup and organization creation.

Lists return at most 100 records; cursor pagination is a future extension. Auth, tenant schema, and routing do not assume four websites. Membership administration, invitation/recovery UX, audit trail, observability, backups, distributed limits, and deployment-specific CSP remain hardening work before a public production launch. No live services were configured during scaffolding.

## Future modules

- Backend AI provider and retrieval services: server-only OpenAI credentials, tenant-filtered retrieval.
- Ingestion workers: tenant-bound jobs, SSRF-safe URL validation, private storage, scanning, chunking, embedding.
- Widget: separate public session protocol, origin controls, anonymous quotas.
- WordPress/WooCommerce: encrypted tenant-bound credentials and explicit installation/connection flows.
- Billing: signed webhooks, idempotency, server-controlled subscription/usage updates.

Phase 1 contains schema and directory extension points only. These features are not active.

Reference behavior: [Supabase getUser](https://supabase.com/docs/reference/javascript/auth-getuser), [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security), [Next.js Proxy](https://nextjs.org/docs/app/api-reference/file-conventions/proxy).

## Diagnosing a sign-in request with no response

The browser sends password sign-in requests directly to the configured Supabase `/auth/v1/token` endpoint. Express on port 4000 does not receive this request. Its CORS settings and logs therefore cannot diagnose a stalled Supabase login.

In browser DevTools, inspect the token request's Status and Timing plus the Console error, rather than only its Payload. A pending request or DNS/connection failure is different from an HTTP response carrying an Auth error code. Do not share passwords or returned session tokens.

Browser Supabase requests now carry a 15-second abort deadline, preserving caller cancellation. Connection failures show an actionable message and release the form's busy state. HTTP error responses still go to the Supabase SDK for normal classification. This improves failure handling; it does not prove connectivity or fix an unavailable Supabase project.

A credential-free check from the same computer as the browser is:

```bash
curl -i --connect-timeout 10 --max-time 15 https://YOUR_PROJECT_REF.supabase.co/auth/v1/health
```

An HTTP response (including 401 for a missing API key) demonstrates that an HTTP server responded. DNS/connection errors or a timeout indicate a transport problem. Check the project URL and project availability in Supabase, then the computer's DNS, VPN, proxy, firewall, or browser extensions as indicated by the actual error. Never disable email verification or database security to address a transport failure.
