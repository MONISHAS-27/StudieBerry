import { openPostgres } from './persistence';

async function main() {
  const check = process.argv.includes('--check');
  const databaseUrl = check ? process.env.DATABASE_URL : process.env.MIGRATION_DATABASE_URL;
  if (!databaseUrl) {
    console.error(check ? 'Set DATABASE_URL to verify the deployment schema.' : 'Set MIGRATION_DATABASE_URL to the direct PostgreSQL connection.');
    process.exitCode = 1;
    return;
  }
  const database = await openPostgres(databaseUrl, { maxConnections: 1, schema: check ? 'verify' : 'migrate' });
  await database.close();
  console.log(check ? 'StudieBerry database schema is ready.' : 'StudieBerry database migrations finished.');
}

main().catch(() => {
  console.error('StudieBerry could not prepare or verify the database schema. Check the connection, role permissions, and migration status.');
  process.exitCode = 1;
});
