import pg from 'pg';
import { readFile } from 'node:fs/promises';
if(!process.env.TEST_DATABASE_URL){console.error('TEST_DATABASE_URL is required. Use a disposable migrated Supabase database.');process.exit(1);}
const client=new pg.Client({connectionString:process.env.TEST_DATABASE_URL});
try{await client.connect();for (const file of ['tenant_isolation.sql', 'private_chat.sql', 'private_knowledge.sql', 'chatbot_builder.sql', 'widget_development.sql']) await client.query(await readFile(new URL('../supabase/tests/' + file,import.meta.url),'utf8'));console.info('Database isolation tests passed (fixtures rolled back).');}catch{console.error('Database isolation tests failed. Check database configuration and run the SQL locally for details.');process.exitCode=1;}finally{await client.end();}
