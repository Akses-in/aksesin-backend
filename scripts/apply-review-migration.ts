import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPrisma, disconnectDatabase } from '../src/lib/prisma.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function run() {
  const db = getPrisma();
  const sqlPath = path.join(__dirname, '..', 'supabase', 'migrations', '20261122220000_place_reviews.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  console.log('Applying place_reviews migration...');
  await db.$executeRawUnsafe(sql);
  console.log('Migration applied successfully!');
  await disconnectDatabase();
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
