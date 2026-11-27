# Phase 1 verification record

Executed in the supplied workspace on 2026-11-26, Node.js 24.21.0 / npm 11.19.0.

| Check | Actual result |
| --- | --- |
| Repository inspection | Empty workspace; no existing project files or applicable parent AGENTS.md |
| Online npm install | Blocked: EAI_AGAIN resolving registry.npmjs.org |
| Offline npm install | Blocked: incomplete cache, ENOTCACHED; backend dependencies absent |
| TypeScript/TSX syntax | Passed: 34 files parsed using cached TypeScript 5.9.3; not semantic type checking |
| JSON manifests/config | Passed: 9 JSON files parsed |
| Native crypto tests | Passed: 4 assertions/tests using actual security.ts helpers |
| JS config/test-runner syntax | Passed: node --check |
| npm run typecheck | Attempted; blocked: tsc not installed in workspace |
| npm run lint | Attempted; blocked: eslint not installed |
| npm test | Attempted; blocked: vitest not installed |
| npm run build | Attempted; blocked: tsup and next not installed |
| Backend and dashboard startup | Attempted; blocked: tsx and next not installed |
| Health HTTP smoke test | Not reachable because backend cannot start |
| npm run test:db | Attempted; blocked: pg dependency missing; no configured test database |
| Migration execution / RLS | Unverified: Supabase CLI, PostgreSQL tools, Docker, and credentials unavailable |
| Auth / browser interaction / responsive rendering | Unverified: dependencies and configured Supabase instance required |
| Dependency vulnerability audit | Unverified: registry unavailable; no lockfile generated |

Native tests cover random API key generation/digests, encryption round-trip with fresh nonces, tenant/key mismatch rejection, and ciphertext tampering. API test files cover authorization, organization membership, support permissions, owner-only deletion, strict body validation, cross-tenant GET/PATCH/DELETE filtering, CORS, rate limits, and health. SQL assertions cover real RLS reads/writes, cross-tenant inserts and moves, composite foreign keys, role escalation, credential table denial, atomic organization ownership, support access, platform-admin access, and anonymous denial. The latter two suites are written but have not passed here.

No Supabase, OpenAI, WordPress, or WooCommerce service is connected. No fake credentials were created. No service role is used by runtime application code. No deployment was performed.

Before Phase 2: restore npm registry access, run npm install, review and commit the generated package-lock.json, execute all documented checks, apply migrations to a disposable Supabase database, pass SQL isolation tests, and complete the manual authentication/browser checklist in README.md. Re-run checks after fixing any findings. The Phase 1 code is present; release acceptance remains pending those validations.

## Follow-up: dashboard setup notice

Dependencies are now present in the workspace. The dashboard `.env.local` used backend-style `SUPABASE_URL` and `SUPABASE_ANON_KEY` names. Renamed these to `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` after checking that the key is a public key. No values were printed. Dashboard environment validation now passes; external Supabase connectivity is not verified.

Fixed a TypeScript narrowing error in the website directory's URL rendering. Full workspace type checking and linting now pass. Backend production build passes, and four Vitest security tests pass. All 12 API tests fail before exercising requests because this execution environment denies local socket binding (`listen EPERM`). Dashboard startup and the default Turbopack build are likewise blocked by socket restrictions. An alternate webpack build failed with `Could not parse output from TypeScript's --showConfig`; production dashboard build remains unverified. Database tests still require TEST_DATABASE_URL.

Restart the dashboard development server after changing NEXT_PUBLIC variables. For a production server, rebuild before restarting because public variables are embedded during the build.

## Follow-up: password sign-in request stalls

Added a 15-second abort deadline to browser Supabase requests, preserving caller abort signals. Auth forms now show an actionable connection error and trim email whitespace. Passwords remain unchanged. This is a resilience fix, not confirmation of the user's network failure cause; the provided payload does not include a response status.

Workspace type checking and linting pass. Eight focused tests pass, including four new tests for stalled requests, cancellation, HTTP error preservation, and connectivity error display. Full tests were rerun: eight pass; twelve API tests remain blocked by `listen EPERM`. Backend build passes; dashboard build remains blocked by Turbopack's restricted port binding. Database tests remain blocked by missing TEST_DATABASE_URL. No credential replay or account change was performed.

## Phase 1 stabilization | 2026-11-27

**Release gate: NO.** The available environment can verify application behavior in memory. Live acceptance still requires a runnable browser environment and a designated Supabase development project.

| Area | Result |
| --- | --- |
| Git | Status and history unavailable. The mounted .git directory contains no metadata. |
| Dependencies | npm ci --dry-run --offline --ignore-scripts --no-audit succeeded. npm ls --all reported no dependency problems. A clean installation and vulnerability audit were outside this check. |
| Environment | Both applications point at the same project and public key. The legacy JWT claims identify the configured project and the anon role, with an expiry in the future. The API port and localhost CORS origin align. Claims were inspected locally and remote key acceptance is unverified. |
| Login timeout | DNS lookup and curl fail for the configured host in this execution environment. DNS tooling also fails to open a network socket. Supabase Auth never received these probes. This establishes the local blocker and leaves the original browser timeout cause undetermined. |
| Hosted Auth | Health and settings probes could not resolve the hostname. Email/password enablement, signup settings, and confirmation policy are unverified on the hosted project. No designated test account was available. Registration, login, logout, and session persistence remain pending. |
| Protected routes | All five dashboard paths redirect anonymous proxy requests to login. Real Node HTTP parsing and Express returned 401 for missing tokens and for an upstream fixture rejecting the token. Authenticated frontend routes and live token validation remain pending. |
| Auth transport failure | Express returns 503 when the SDK reports a retryable Auth fetch failure. Missing or rejected credentials still return 401. Verified with an upstream fetch fixture through the actual Express and SDK path. |
| Backend health | In-memory HTTP request returned 200 with the expected health body. Live port smoke test pending. |
| Org and website CRUD | Twelve in-memory HTTP checks passed through Express and the Supabase SDK with an upstream data fixture. These cover create, list, read, update, delete, and absence after deletion for both resources. Four additional API checks verified forbidden membership and rejection of foreign website IDs. Persistent CRUD and PostgreSQL RLS remain pending. |
| Migrations and RLS | Reviewed policies, grants, and tenant foreign keys. No test database URL or local Supabase/PostgreSQL runtime is available. npm run test:db stopped before connecting. No database changes were made. |
| Lint and type checking | Both pass across the workspace. |
| Test suite | Eight focused tests pass. Twelve Supertest cases fail to start with listen EPERM. The direct in-memory handler checks above do not count as passing Supertest cases. |
| Production builds | Backend passes. Turbopack cannot bind its CSS worker socket. Webpack fallback could not parse tsc --showConfig output because the compiler subprocess returned empty output in this environment. Standalone TypeScript checking passes. |
| Browser | Dashboard startup on 127.0.0.1:3000 is denied by the sandbox. Browser rendering and user flows remain pending. |

To close the release gate, run on a host with outbound Supabase DNS and local ports. Use a designated development Supabase database and two disposable test accounts. Provide the database connection through TEST_DATABASE_URL in that environment. Verify hosted Auth settings and redirects, apply the migrations to the designated database, then run the rollback-based SQL suite. Complete the browser and live CRUD acceptance flows and run the production build and full test suite. Use a checkout with Git metadata to review change status.

## Phase 1 follow-up | 2026-11-27

The developer confirmed that the frontend and backend start, Supabase Auth health responds, both migrations were deployed, four organizations were created, website registration and retrieval work, the dashboard database error was resolved, and both production builds passed on their host. These confirmations are recorded separately from the checks run in this workspace.

| Check | Result in this workspace |
| --- | --- |
| Git | Clean at start on master, checkpoint 2f275ed. Local app configuration and Supabase link metadata are ignored by Git. No checkpoint was made because live acceptance remains pending. |
| Supabase CLI config | CLI 3.4.0 reported the deprecated auth.email.enable_signup field. Changed it to auth.email.enabled with the same true value. The CLI validated the updated TOML with zero warnings or errors. |
| Auth and session | With a simulated Supabase service, password sign-in wrote session cookies, a new protected dashboard request passed server-side user verification, and logout cleared the cookies and restored the login redirect. Live account and browser checks remain pending. |
| Org and website CRUD | Twelve in-memory CRUD checks and four cross-tenant API checks passed against simulated upstream data. The developer confirmed live website creation and retrieval. Full persistent CRUD remains pending. |
| Authorization review | Next.js verifies the user through Supabase on protected requests. Express verifies the bearer token, looks up the caller's profile and organization membership, and uses that token for database requests. Website resource queries include the organization ID. Role assignment is restricted to trusted administration in the deployed migration source. These observations do not certify live grants or role assignments. |
| Existing profiles and permissions | Reviewed the profile trigger, self-read and display-name grants, membership policy, and platform-admin path in source. Existing hosted profiles and assignments remain unaudited. |
| PostgreSQL RLS | npm run test:db stopped because TEST_DATABASE_URL is unset. The local CLI also reported that Docker and Podman are unavailable. No test database or disposable accounts were configured. No hosted rows were read or changed. |
| Regression checks | Lint and type checking passed. Eight focused tests passed. Twelve Supertest cases were blocked by local socket binding restrictions. The hosted Auth probe failed to resolve DNS in this workspace. |

A project operator with approved database access can run these read-only checks to review existing role counts and missing profile or owner records without exporting user details:

```sql
select count(*) as users_without_profiles
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

select platform_role, count(*) from public.profiles group by platform_role;
select role, count(*) from public.organization_members group by role;

select count(*) as organizations_without_owners
from public.organizations o
where not exists (
  select 1 from public.organization_members m
  where m.organization_id = o.id and m.role = 'organization_owner'
);
```

Review individual platform admin and organization membership assignments privately against the expected roster. For live acceptance, use two disposable users who own different organizations in a designated test project. In separate browser profiles, verify login, page reload, logout, and protected navigation. Create a test organization and website, confirm persistence after reload, update both, and delete only the test records. Verify that the second account cannot read or mutate those records through the API or Supabase REST. Run the rollback-based SQL suite with TEST_DATABASE_URL pointed at the disposable migrated database. Preserve the four existing business records.

**Phase 2 readiness remains NO** until the live session, persistent CRUD, role audit, and PostgreSQL isolation checks pass.
