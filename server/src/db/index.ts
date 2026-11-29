import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import postgres from 'postgres';
import * as schema from './schema.js';

export function createDb(url: string) {
  const client = postgres(url, { max: 10, onnotice: () => {} });
  const db = drizzle(client, { schema });
  return { db, client };
}

export type Db = ReturnType<typeof createDb>['db'];

export async function runMigrations(db: Db) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Works from both src/db (tsx) and dist/db (compiled): migrations live in server/drizzle.
  const migrationsFolder = path.resolve(here, '..', '..', 'drizzle');
  await migrate(db, { migrationsFolder });
}
