import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPrisma, disconnectDatabase } from '../src/lib/prisma.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function run() {
  const db = getPrisma();
  const sqlPath = path.join(__dirname, '..', 'supabase', 'migrations', '20261212180000_location_reports_and_rewards.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  console.log('Applying location_reports_and_rewards migration...');
  await db.$executeRawUnsafe(sql);
  console.log('Migration applied successfully!');
  await disconnectDatabase();
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
