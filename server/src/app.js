import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { pool } from './db.js';
import { HttpError } from './lib/core.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import scheduleRoutes from './routes/schedule.js';
import homeworkRoutes from './routes/homework.js';
import gradesRoutes from './routes/grades.js';
import chatsRoutes from './routes/chats.js';
import miscRoutes from './routes/misc.js';

export const app = express();
if (config.trustProxy) app.set('trust proxy', config.trustProxy === 'true' ? 1 : config.trustProxy);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"]
    }
  }
}));
app.use(cors({ origin: config.clientOrigin, credentials: true }));

const small = express.json({ limit: '200kb' });
const big = express.json({ limit: '25mb' });
const isUpload = (req) => req.method === 'POST' && /^\/api\/(homework\/\d+\/submit|chats\/\d+\/messages)$/.test(req.path);
app.use((req, res, next) => (isUpload(req) ? big : small)(req, res, next));
app.use(cookieParser());

app.get('/api/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ status: 'ok', database: 'connected' }); }
  catch { res.status(503).json({ status: 'error', database: 'unavailable' }); }
});

for (const r of [authRoutes, adminRoutes, scheduleRoutes, homeworkRoutes, gradesRoutes, chatsRoutes, miscRoutes]) app.use('/api', r);

app.use('/api', (_req, res) => res.status(404).json({ error: 'Маршрут не найден' }));

const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
} else {
  app.get('/', (_req, res) => res.type('text').send('ННГАСУ API работает. Интерфейс: соберите клиент (npm run build) или откройте dev-сервер Vite на http://localhost:5173'));
}

app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Слишком большой запрос' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Некорректный JSON' });
  if (err?.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Такая запись уже существует.' });
  if (err?.code === 'ER_ROW_IS_REFERENCED_2') return res.status(409).json({ error: 'Запись используется в других данных.' });
  console.error(err);
  res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
});
