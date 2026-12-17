import { app } from './app.js';
import { config } from './config.js';
import { syncAll } from './lib/chats.js';

app.listen(config.port, () => {
  console.log(`ННГАСУ API запущен: http://localhost:${config.port}`);
  syncAll().catch((e) => console.error('Не удалось синхронизировать чаты:', e.message));
});
