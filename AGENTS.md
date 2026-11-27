# Blue Lines AI engineering rules

- Preserve the npm workspaces and the requested Next.js/Express/Supabase stack.
- Phase 1 is the current boundary. Do not activate AI, crawling, widgets, billing, WooCommerce, or WordPress connections without a new request.
- Tenant tables require organization_id, RLS, and composite foreign keys for tenant-owned parents.
- Use the caller's verified Supabase token for API database operations. Never use service-role credentials to simplify CRUD.
- Only trusted SQL administration may assign platform administrators or organization memberships in Phase 1.
- Never authorize from user_metadata. Never log tokens, passwords, message content, or integration credentials.
- Validate all incoming payloads with strict shared schemas. Always scope child-resource queries by organization and ID.
- Maintain authorization and real database isolation tests when changing access rules.
- Run npm run typecheck, npm run lint, npm test, npm run build and npm run test:db against a disposable migrated Supabase database. Report blocked checks honestly.
- Do not commit real .env files or secrets. Generate and commit package-lock.json once dependencies can be installed.
