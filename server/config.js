import path from 'node:path';

function number(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, not "${raw}"`);
  }
  return value;
}

export const config = {
  port: number('PORT', 4528, 1, 65535),
  dataDir: path.resolve(process.env.LATTITUDE_DATA || 'data'),
  retentionDays: number('LATTITUDE_RETENTION_DAYS', 365, 1, 3650),
  password: process.env.LATTITUDE_PASSWORD || '',
};
