import 'dotenv/config';
import {startServer} from './backend/src/index.js';

startServer().catch((err) => {
  console.error('[McServerDashboard] Failed to start server:', err);
  process.exit(1);
});
