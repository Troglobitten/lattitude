import { config } from './config.js';
import { startApp } from './app.js';

let app;
try {
  app = await startApp(config);
} catch (error) {
  // The usual cause in Docker: a mounted folder that belongs to another user.
  const unwritable = ['EACCES', 'EROFS'].includes(error.code) || /unable to open|readonly/.test(error.message);
  const taken = error.code === 'EADDRINUSE';
  if (!unwritable && !taken) throw error;
  console.error(taken
    ? `Port ${config.port} is already in use. Choose another one with PORT.`
    : `Lattitude cannot write to its data folder ${config.dataDir}. Give that folder to user ${process.getuid?.()}, or set PUID and PGID to its owner`);
  process.exit(1);
}
console.log(`Lattitude ${app.version} is running on http://localhost:${app.port}`);
console.log(`History is kept in ${config.dataDir} for ${config.retentionDays} days`);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await app.stop();
    process.exit(0);
  });
}
