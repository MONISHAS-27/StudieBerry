const { nodeFileTrace } = require('@vercel/nft');
const { execFileSync } = require('node:child_process');
const { copyFile, cp, mkdir, rm, writeFile } = require('node:fs/promises');
const { dirname, join, resolve } = require('node:path');

async function main() {
  const root = resolve(__dirname, '..');
  if (process.env.VERCEL_ENV === 'production') {
    execFileSync(process.execPath, [join(root, 'apps/api/dist/migrate-postgres.js'), '--check'], { cwd: root, stdio: 'inherit' });
  }
  const output = join(root, '.vercel/output');
  const fn = join(output, 'functions/api.func');
  const handler = 'apps/api/dist/vercel.js';
  const { fileList } = await nodeFileTrace([join(root, handler)], { base: root, processCwd: root });

  await rm(output, { recursive: true, force: true });
  await mkdir(fn, { recursive: true });
  await cp(join(root, 'apps/web/dist'), join(output, 'static'), { recursive: true });
  for (const file of fileList) {
    const destination = join(fn, file);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(root, file), destination);
  }
  // Exercise the function entry point with native CommonJS-to-ESM require disabled.
  execFileSync(process.execPath, ['--no-experimental-require-module', '-e', 'require(process.argv[1])', join(fn, handler)], {
    cwd: fn, stdio: 'inherit',
  });
  await writeFile(join(fn, '.vc-config.json'), JSON.stringify({
    runtime: 'nodejs24.x', handler, launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 120,
  }, null, 2));
  await writeFile(join(output, 'config.json'), JSON.stringify({
    version: 3,
    routes: [
      { src: '^/api(?:/.*)?$', dest: '/api' },
      { src: '^/$', dest: '/index.html' },
      { handle: 'filesystem' },
      { src: '^/(?:courses|journal|signin|signup|account|verify-email|forgot-password|reset-password)/?$', dest: '/index.html' },
      { src: '^/journal/timesheet/[^/.]+/?$', dest: '/index.html' },
      { src: '^/classrooms/[^/.]+(?:/(?:quiz|lessons/[^/.]+))?/?$', dest: '/index.html' },
    ],
    crons: [{ path: '/api/jobs/reminders', schedule: '0 16 * * *' }],
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
