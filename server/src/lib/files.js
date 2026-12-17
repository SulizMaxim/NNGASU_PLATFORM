import path from 'node:path';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const startsWith = (b, sig) => sig.every((x, i) => b[i] === x);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const zip = (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06]);
const ole = (b) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const text = (b) => !b.subarray(0, 8192).includes(0);
const jpeg = (b) => startsWith(b, [0xff, 0xd8, 0xff]);

export const FILE_TYPES = {
  pdf: { mime: 'application/pdf', check: (b) => startsWith(b, ascii('%PDF')) },
  doc: { mime: 'application/msword', check: ole },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', check: zip },
  xls: { mime: 'application/vnd.ms-excel', check: ole },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', check: zip },
  ppt: { mime: 'application/vnd.ms-powerpoint', check: ole },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', check: zip },
  txt: { mime: 'text/plain; charset=utf-8', check: text },
  rtf: { mime: 'application/rtf', check: (b) => startsWith(b, ascii('{\\rtf')) },
  png: { mime: 'image/png', check: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47]) },
  jpg: { mime: 'image/jpeg', check: jpeg },
  jpeg: { mime: 'image/jpeg', check: jpeg },
  zip: { mime: 'application/zip', check: zip }
};

const UNSAFE_NAME = /[\u0000-\u001f<>:"/\\|?*]/g;

/** Проверяет присланный файл {name,data(base64)}: расширение, размер и сигнатуру содержимого. Бросает Error с текстом для пользователя. */
export function validateUpload(file) {
  if (!file || typeof file.data !== 'string' || !file.name) throw new Error('Некорректный файл');
  const name = path.basename(String(file.name)).replace(UNSAFE_NAME, '_').slice(0, 255);
  const ext = path.extname(name).slice(1).toLowerCase();
  const type = FILE_TYPES[ext];
  if (!type) throw new Error('Формат файла не поддерживается. Разрешены PDF, Office, TXT, RTF, PNG/JPG и ZIP.');
  if (file.data.length > Math.ceil((MAX_FILE_BYTES * 4) / 3) + 8) throw new Error('Размер файла должен быть не более 5 МБ');
  const buffer = Buffer.from(file.data, 'base64');
  if (!buffer.length) throw new Error('Файл пуст');
  if (buffer.length > MAX_FILE_BYTES) throw new Error('Размер файла должен быть не более 5 МБ');
  if (!type.check(buffer)) throw new Error(`Содержимое файла «${name}» не соответствует его формату`);
  return { name, ext, mime: type.mime, buffer };
}

export const mimeForName = (name) => FILE_TYPES[path.extname(name).slice(1).toLowerCase()]?.mime || 'application/octet-stream';
