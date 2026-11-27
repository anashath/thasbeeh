import { loadConfig, assertConfig } from './config.js';
import { makePool } from './db.js';
import { createApp } from './app.js';

const config = loadConfig();
assertConfig(config);
const pool = makePool(config.databaseUrl, config.dbPoolMax);
const app = createApp({ pool, config });
const server = app.listen(config.port, () => console.log(`api listening on :${config.port}`));
const stop = () => server.close(() => pool.end().then(() => process.exit(0)));
process.on('SIGTERM', stop); process.on('SIGINT', stop);
