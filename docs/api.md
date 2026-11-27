# Phase 1 API

Base URL: http://localhost:4000. Protected requests require `Authorization: Bearer <Supabase access token>`. JSON request bodies use `Content-Type: application/json`. Success responses have `{ "data": ... }`; deletions return 204. Errors have `{ "error": { "message": "...", "requestId": "..." } }` (rate-limit responses have only message). Lists are limited to 100 records.

| Method | Route | Body / requirement |
| --- | --- | --- |
| GET | /health | Public liveness, no external connectivity claim |
| GET | /api/organizations | Accessible organizations |
| POST | /api/organizations | `{ "name": "Blue Lines Tech" }`; atomic owner creation |
| GET | /api/organizations/:organizationId | Member or platform admin |
| PATCH | /api/organizations/:organizationId | `{ "name": "New name" }`; owner/admin |
| DELETE | /api/organizations/:organizationId | Owner or platform admin; cascading permanent deletion |
| GET | /api/organizations/:organizationId/websites | Member or platform admin |
| POST | /api/organizations/:organizationId/websites | `{ "name": "Blue Lines Art", "url": "https://bluelinesart.com/" }`; owner/admin |
| GET | /api/organizations/:organizationId/websites/:websiteId | Member or platform admin |
| PATCH | /api/organizations/:organizationId/websites/:websiteId | name and/or url; owner/admin |
| DELETE | /api/organizations/:organizationId/websites/:websiteId | Owner/admin; cascading permanent deletion |

Requests cannot set organization_id, roles, IDs, or timestamps in bodies. URLs are stored as metadata only. Status codes include 400 for invalid input, 401 for an invalid or missing token, 403 for forbidden access, 404 for an absent or inaccessible record, 409 for a duplicate, 413 for an oversized body, 429 for throttling, 500 for internal errors, and 503 when Supabase Auth is temporarily unreachable or returns a retryable error.
