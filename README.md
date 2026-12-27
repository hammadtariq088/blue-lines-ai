# Blue Lines AI

Blue Lines AI is a multi-tenant platform for building website chatbots, handling customer conversations, and managing leads. Teams can tailor a chatbot to each website, answer questions from approved knowledge sources, and bring a human agent into the conversation when needed.

## What you can do

- **Build and publish chatbots.** Configure branding, welcome messages, supported languages, and allowed website origins. Preview changes and run private tests before publishing.
- **Answer from your knowledge base.** Index approved website content, documents, and FAQs. The assistant retrieves relevant passages and cites its sources.
- **Manage customer conversations.** Review transcripts, assign agents, add internal notes, and switch between AI and human support.
- **Capture and follow up with leads.** Collect contact details with consent, manage leads in a table or Kanban pipeline, and export records with the appropriate permissions.
- **Track activity and usage.** View conversation, support, and lead metrics alongside AI token usage, quota balances, and estimated costs.
- **Embed chat on your website.** Use the lightweight Shadow DOM widget or install the WordPress plugin. [Widget guide](docs/widget.md) · [WordPress setup](integrations/wordpress/README.md) · [Download the plugin ZIP](integrations/wordpress/blue-lines-ai-chat.zip)

## Tech stack

| Component | Technology |
| --- | --- |
| Dashboard | Next.js, TypeScript, Tailwind CSS, shadcn-style UI, Recharts |
| API and knowledge worker | Node.js, Express, TypeScript |
| Authentication and data | Supabase Auth, PostgreSQL, row-level security, pgvector, Supabase Storage |
| AI | OpenAI Responses API and embeddings |
| Website widget | Vanilla JavaScript, CSS, Shadow DOM |
| Deployment | Vercel dashboard, Render API and worker, Supabase Cloud |

## Getting started

### Requirements

- Node.js 22.12 or later in the 22.x line, or Node.js 24, with npm 10 or later.
- The Supabase CLI and Docker for local development, or a dedicated hosted development Supabase project.

### Install and configure

```bash
npm ci
cp apps/backend/.env.example apps/backend/.env
cp apps/dashboard/.env.example apps/dashboard/.env.local
```

For local Supabase, start the services and check their connection details. A fresh installation applies the repository migrations. Run `supabase db reset` only when you intend to recreate a disposable local database.

```bash
supabase start
supabase status
```

For hosted development, apply the migrations in filename order to your development project. Configure email confirmation and allow `http://localhost:3000/auth/callback` in Supabase Auth. [Database migrations](supabase/migrations) · [AI quota setup](docs/ai-quota.md) · [Deployment and authentication setup](docs/vercel-render-deployment.md)

| Environment file | Values to set |
| --- | --- |
| `apps/backend/.env` | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `CORS_ORIGINS`. Use `http://localhost:3000` as the local dashboard origin. |
| `apps/dashboard/.env.local` | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_API_URL`. Use `http://localhost:4000` for the local API. |

Use the public anon key for both applications. Keep OpenAI keys and other privileged credentials in server environment variables. [Backend environment example](apps/backend/.env.example) · [Dashboard environment example](apps/dashboard/.env.example)

### Run locally

```bash
npm run dev
```

Open the dashboard at `http://localhost:3000`. The API runs at `http://localhost:4000`, with a health endpoint at `/health`. Register, confirm your email through the local mail viewer, then create an organization and add a website. Hosted development uses the email delivery configured for that Supabase project.

## Feature configuration

The base workspace runs with Supabase and its public anon key. Live AI, knowledge ingestion, the staff support workspace, and public widget routes are opt-in.

- Set `SUPPORT_WORKSPACE_ENABLED=true` on the API after applying all migrations to use the inbox, CRM, analytics, and notifications.
- Production visitor support requires `PRODUCTION_WIDGET_SUPPORT_ENABLED=true`, an enabled staff workspace, and the existing production widget configuration. Configure exact allowed origins and publish the chatbot before installation. [Deployment runbook](docs/vercel-render-deployment.md)
- The standalone widget demo uses local sample replies and runs without Supabase or OpenAI credentials. [Run the widget demo](docs/widget.md#standalone-demo)

## Testing and packaging

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:demo -w @blue-lines/widget
npm run package:wordpress
npm audit
```

Set `TEST_DATABASE_URL` to a disposable Supabase database with all migrations applied, then run `npm run test:db` for the PostgreSQL, tenant isolation, and concurrency checks. Use a separate staging environment to verify hosted authentication, deployment settings, and the installed WordPress connection. [Verification record](docs/development-progress.md)

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/dashboard` | Dashboard and authenticated workspace |
| `apps/backend` | API, chat runtime, and knowledge worker |
| `apps/widget` | Website widget and standalone demo |
| `packages/shared` | Validation schemas, domain types, and widget contract |
| `integrations/wordpress` | WordPress plugin, packaging, and integration tests |
| `supabase` | Database migrations, local configuration, and SQL tests |
| `docs` | Architecture, API reference, deployment, and development history |

## Documentation

- [Architecture](docs/architecture.md)
- [API reference](docs/api.md)
- [Knowledge base](docs/knowledge-base.md)
- [Chatbot builder](docs/chatbot-builder.md)
- [Vercel and Render deployment](docs/vercel-render-deployment.md)
- [Development history and verification](docs/development-progress.md)
