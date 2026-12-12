import pg from 'pg';
import { readConfig } from '../server/config.js';
import { migrateDatabase } from '../server/database.js';
const pool = new pg.Pool({ connectionString: readConfig().databaseUrl });
try { await migrateDatabase(pool); console.log('Migrations applied'); }
finally { await pool.end(); }
