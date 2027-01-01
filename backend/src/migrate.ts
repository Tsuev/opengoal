import { loadConfig } from './config.js';
import { createDatabase } from './db.js';

const config = loadConfig();
const appDb = createDatabase(config.databasePath);
appDb.close();
process.stdout.write('OpenGoal migrations applied\n');
