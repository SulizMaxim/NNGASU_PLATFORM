import nodemailer from 'nodemailer';
import { config } from '../config.js';

const transport = config.smtp ? nodemailer.createTransport(config.smtp) : null;

export async function sendMail(to, subject, text) {
  if (!transport) {
    console.log(`\n[MAIL — SMTP не настроен] Кому: ${to}\nТема: ${subject}\n${text}\n`);
    return false;
  }
  await transport.sendMail({ from: config.smtp.from, to, subject, text });
  return true;
}
