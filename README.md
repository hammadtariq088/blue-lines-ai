# Blue Lines AI

Blue Lines Tech's multi-tenant chatbot SaaS. Use the [Vercel and Render deployment runbook](docs/vercel-render-deployment.md) for production setup, feature activation, and rollback.

## Requirements

- Node.js 22.12+ on the 22.x line, or Node 24 (Render is pinned to 24.23.0), npm 10+ and registry access.
- A dedicated Supabase project, or Supabase CLI plus Docker for local Supabase.
- PostgreSQL connection access to a disposable Supabase database for integration tests.

## Install

```bash
npm install
cp apps/backend/.env.example apps/backend/.env
cp apps/dashboard/.env.example apps/dashboard/.env.local
```

Populate the environment files with your project's URL and public anon key. These are intentionally blank in examples; no external account is connected. Do not substitute the service-role key. The frontend uses only NEXT_PUBLIC variables. Root `.env.example` is a reference, not automatically loaded by the apps.

| Variable | App | Required |
| --- | --- | --- |
| NEXT_PUBLIC_SUPABASE_URL | dashboard | Supabase project URL |
| NEXT_PUBLIC_SUPABASE_ANON_KEY | dashboard | Public anon key |
| NEXT_PUBLIC_API_URL | dashboard | API origin, default example http://localhost:4000 |
| SUPABASE_URL | backend | Same Supabase project URL |
| SUPABASE_ANON_KEY | backend | Public anon key, never service-role |
| CORS_ORIGINS | backend | Comma-separated exact dashboard origins, no trailing slash/wildcard |
| PORT | backend | Optional, defaults to 4000 |
| NODE_ENV | backend | development/test/production |
| CREDENTIAL_ENCRYPTION_KEY | backend | Optional in Phase 1; 64 hex characters from `openssl rand -hex 32` before enabling credential persistence |
| TEST_DATABASE_URL | test runner | Privileged connection to a disposable migrated Supabase database |

The base dashboard and API require only the Supabase public key. Optional AI runtimes use server-side credentials. Frontend public variables are embedded at build time; rebuild when changing them.

## Database and authentication

For local Supabase, install the official Supabase CLI and Docker, then:

```bash
supabase start
supabase db reset
supabase status
```

Use the URL and public anon key returned by your own instance. Database reset deletes local data; use only a development instance. config.toml enables email confirmation and a 12-character password minimum. Open the local email viewer URL shown by the CLI to confirm registrations.

For hosted development, create a dedicated Supabase project and apply the migrations in order through the SQL editor, or:

```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase db push
```

Review the target project before pushing. Configure Supabase Auth: enable email/password signup, email confirmation, a minimum password length of 12, Site URL `http://localhost:3000`, and allowed redirect `http://localhost:3000/auth/callback`. Configure production SMTP and exact HTTPS redirect URLs for deployment. Schema migrations do not configure hosted Auth settings.

Migrations:

1. `202611260001_foundation.sql`: all 15 tables, roles, auth profile trigger, composite tenant foreign keys, indexes, pgvector/HNSW, RLS, restricted grants, atomic organization RPC.
2. `202611260002_storage.sql`: private knowledge-documents bucket; no client access yet.

Seed contains onboarding notes only; it creates no fake accounts or unowned tenants. Register, confirm email, sign in, then create your first organization. Add these website records to the correct organization(s): Blue Lines Art (`https://bluelinesart.com/`), Blue Lines Tech (`https://bluelinestech.com/`), Khoshbu (`https://khoshbu.com/`), Comeraa (`https://comeraa.com/`). This records metadata and does not connect WordPress.

Optional trusted administration, through Supabase SQL editor only, using real UUIDs:

```sql
-- Grant global access only to a trusted operator.
update public.profiles set platform_role = 'platform_admin' where id = 'REAL_AUTH_USER_UUID';
-- The user must already have registered. Owner/admin/support roles are tenant-specific.
insert into public.organization_members (organization_id, user_id, role)
values ('REAL_ORGANIZATION_UUID', 'REAL_AUTH_USER_UUID', 'support_agent');
```

## Start

```bash
npm run dev
# Or separately:
npm run dev -w @blue-lines/backend
npm run dev -w @blue-lines/dashboard
```

Dashboard: http://localhost:3000. API: http://localhost:4000.

```bash
curl http://localhost:4000/health
# Expected: {"status":"ok","service":"blue-lines-ai-api"}
curl -i http://localhost:4000/api/organizations
# Expected: HTTP 401
```

Without public configuration, the dashboard shows setup instructions and protected routes redirect to login. Backend startup fails fast with missing configuration field names; it does not print secrets.

Production build/start (configure real deployment variables first):

```bash
npm run build
npm run start -w @blue-lines/backend
npm run start -w @blue-lines/dashboard
```

Run these two start commands in separate terminals or under a process manager. Use HTTPS, secret management, backups, and a carefully configured proxy. See deployment limitations in docs/architecture.md.

## Checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
# Set TEST_DATABASE_URL securely in your shell, then:
npm run test:db
# Dependency-free crypto tests, also usable before installation:
node --test apps/backend/test/crypto.native.test.mjs
```

API tests inject a mock verifier/database to exercise authorization and tenant filters. They do not prove live Supabase JWT verification or database policies. `test:db` runs real PostgreSQL assertions as authenticated/anon roles and rolls back fixtures. It requires a migrated, disposable Supabase database and a privileged connection; do not use production.

Manual acceptance after configuration: register/confirm/login; check protected pages after logout; create two users and separate organizations; verify each sees only its own records; grant a support role and verify writes fail; test direct Supabase REST access as well as backend access; test token expiry, mobile navigation, and light/dark themes.

## Structure

```text
apps/
  dashboard/            Next.js, Supabase SSR, Tailwind, shadcn-style UI primitives
    src/app/            Login, register, callback, protected workspace pages
    src/components/     Responsive shell, forms, CRUD screens, UI primitives
    src/lib/            Validated public config, API and Supabase clients
  backend/
    src/                Express API, environment validation, security helpers
    test/               Authorization, crypto, request validation tests
  widget/               Future vanilla JS/CSS widget boundary
packages/shared/        Shared strict Zod schemas and domain types
integrations/wordpress/ Future PHP plugin boundary
supabase/
  migrations/           Foundation and private storage
  tests/                Executable PostgreSQL/RLS isolation assertions
  config.toml           Local Supabase configuration
  seed.sql              Safe onboarding notes
scripts/                Database test runner
docs/                   Architecture, API, verification status
```

## Verification and Phase 2

See [verification status](docs/verification.md) for actual results and environment blockers. This is an implemented Phase 1 foundation, **not a verified production release**. Resolve dependency installation, generate/review the lockfile, pass all checks, and run live Supabase authentication/RLS acceptance before starting Phase 2. No credentials, WordPress connections, deployments, or external service readiness are implied.
