import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const uploadDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../uploads');
fs.mkdirSync(uploadDir, { recursive: true });
