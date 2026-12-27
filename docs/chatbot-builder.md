# Phase 5 chatbot builder

Open **Chatbots** and select an existing organization and website in the workspace switcher. The builder uses the existing website and chatbot tables. The four templates can be applied to an editable draft. Applying a template does not create an organization, website, or chatbot until you save the new chatbot. The templates describe enquiry workflows and contain no actual prices, stock, policies, contact details, or service commitments.

## Authoring and testing

- **General** shows the assigned organization and website plus the name, description, and template selector. Assignment scope cannot be changed on an existing chatbot.
- **Appearance** controls the avatar, business logo, colors, launcher, placement, dimensions, theme, radius, and optional Blue Lines AI attribution. Assets are inline PNG only, up to 24 KB and 512 × 512 pixels each. No remote images, SVG, or executable configuration are accepted.
- **AI Behavior** configures the default language, personality, instructions, welcome prompt, suggested questions, composer placeholder, and approved human handoff details. Keep private instructions free of credentials.
- **Knowledge** lists sources assigned to the same website and chatbot. Select the ones to use in a private RAG test. Retrieval also verifies the tenant, website, chatbot, model, readiness, and relevance at query time. A newly managed draft starts with an empty selection. Legacy bots retain Phase 4 retrieval behavior until their first builder save. A duplicate starts with no source selection.
- **Leads** saves future preferences. Publication requires a privacy URL, consent copy, and at least one contact field when lead capture is enabled. This phase does not collect the preview visitor's details.
- **Deployment** controls exact allowed domain names, daily chat, knowledge and catalog allowances, a monthly USD limit and a request limit, and lifecycle actions. A published configuration is a stored snapshot. It does not install the widget, change DNS, or open public chat.

The preview reads the unsaved widget settings locally and updates immediately. It supports desktop and mobile presets, an interactive launcher and composer, suggested questions, and a support panel. It produces no simulated business answers and calls no AI provider. Use **Save draft**, **Open AI test**, then **New test** and **Send message** for a real private request. That option still requires the existing approved development settings and is disabled for paused chatbots. Changing draft fields does not alter the published snapshot. The private tester and knowledge retrieval use the saved draft.

## Lifecycle and permissions

The migration `202611290001_chatbot_builder.sql` adds separate draft and published widget and AI fields to `chatbots`. The widget fields exclude the private instructions, personality, internal budget, and source identifiers. No public read endpoint is provided. Supabase grants do not expose the configuration columns through direct table reads. The builder's authenticated RPC checks the verified user's owner or administrator membership and exact website. Optimistic revisions reject stale updates. Budget changes share the existing atomic reservation lock.

Publishing copies the saved draft to the two snapshot fields in a single database operation. Disabling preserves the snapshot and blocks new private AI replies. Publish again to re-enable. Duplicate copies configuration only in the same website and creates an unpublished draft. It does not copy transcripts, knowledge sources, or source selections. Delete requires dashboard confirmation and removes that chatbot, its test conversations, and assigned sources through the existing foreign keys. Private attachment cleanup follows the existing Knowledge Base cleanup procedure. The organization and website remain.

## Private API

Base path `/api/organizations/:organizationId/websites/:websiteId/builder`. All operations require a Supabase bearer token and organization owner or administrator access. Responses are private. No service-role key is introduced for the builder.

| Method and suffix | Behavior |
| --- | --- |
| GET `/` | List chatbot summaries and private test availability |
| GET `/:botId` | Load the saved draft, revision, and assigned source summaries |
| POST `/` | Create from `{draft, revision: 0}` |
| PATCH `/:botId` | Save `{draft, revision}` |
| POST `/:botId/publish` | Publish the saved revision |
| POST `/:botId/disable` | Pause the chatbot |
| POST `/:botId/duplicate` | Create an unpublished copy |
| DELETE `/:botId` | Delete the current revision |

Lifecycle requests take `{revision}`. A stale revision returns HTTP 409. The existing private SSE endpoint is unchanged as the entry point for actual messages. Live AI and ingestion retain their disabled defaults and the existing development approval gates.

## Verification before release

Apply the migration and run `npm run test:db` only on a designated disposable Supabase database. Verify login and roles with two tenant accounts, save and reload a draft, publish and confirm later draft edits are separate, test allowed and forbidden knowledge sources, and exercise disable, duplicate, and deletion with disposable fixtures. Also check keyboard navigation and the layout on a real mobile browser. The unresolved Phase 1 authentication and Phase 3/4 live RLS, Storage, quota, and model checks still gate public work. Keep public access off.
