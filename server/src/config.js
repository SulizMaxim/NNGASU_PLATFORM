import 'dotenv/config';

const secret = process.env.JWT_SECRET;
const production = process.env.NODE_ENV === 'production';
if (!secret || secret.length < 32) throw new Error('JWT_SECRET must be set in server/.env and contain at least 32 characters.');
if (production && /replace|changeme|secret_here/i.test(secret)) throw new Error('JWT_SECRET содержит значение-заглушку. Задайте уникальный секрет.');

export const config = {
  production,
  jwtSecret: secret,
  port: Number(process.env.PORT || 4000),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  appUrl: process.env.APP_URL || process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : production,
  trustProxy: process.env.TRUST_PROXY || '',
  requireEmailVerification: process.env.REQUIRE_EMAIL_VERIFICATION === 'true',
  smtp: process.env.SMTP_HOST ? {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    from: process.env.SMTP_FROM || process.env.SMTP_USER
  } : null
};
