-- Private bucket reserved for future ingestion. No upload or download access in Phase 1.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('knowledge-documents','knowledge-documents',false,10485760,array['application/pdf','text/plain','text/csv'])
on conflict(id) do nothing;
-- No storage.objects policies: browser access is denied by default.
