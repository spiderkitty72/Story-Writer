import { loadConfig } from './config.js';
import { createDb, runMigrations } from './db/index.js';
import { buildApp } from './app.js';
import { randomToken } from './lib/crypto.js';
import { count } from 'drizzle-orm';
import { users } from './db/schema.js';

async function main() {
  const config = loadConfig();
  const { db, client } = createDb(config.DATABASE_URL);
  await waitForDb(client);
  await runMigrations(db);

  const [row] = await db.select({ n: count() }).from(users);
  const state = { setupToken: null as string | null };
  if ((row?.n ?? 0) === 0) state.setupToken = config.SETUP_TOKEN || randomToken(18);

  const app = await buildApp(config, db, state);
  await app.listen({ port: config.PORT, host: config.HOST });

  if (state.setupToken) {
    const line = '='.repeat(64);
    // Printed to stdout on purpose so it shows in `docker compose logs`.
    console.log(`\n${line}\n  Story Writer has no accounts yet.\n  Open the app and create the admin account with this setup token:\n\n    ${state.setupToken}\n\n${line}\n`);
  }

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await client.end({ timeout: 5 });
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

async function waitForDb(client: ReturnType<typeof createDb>['client']) {
  for (let i = 1; ; i++) {
    try {
      await client`select 1`;
      return;
    } catch (err) {
      if (i >= 30) throw err;
      console.log(`Waiting for database (${i})...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
