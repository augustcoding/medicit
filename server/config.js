import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Load .env from the project root regardless of where node was started from.
dotenv.config({ path: path.join(rootDir, '.env'), quiet: true });

function intFromEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export const config = {
  rootDir,
  distDir: path.join(rootDir, 'dist'),
  port: intFromEnv('PORT', 8787, 1, 65535),
  apiKey: (process.env.API_KEY || process.env.GEMINI_API_KEY || '').trim(),
  model: (process.env.LLM_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim(),
  fallbackModel: (process.env.LLM_FALLBACK_MODEL ?? 'gemini-3.1-flash-lite').trim(),
  ncbiApiKey: (process.env.NCBI_API_KEY || '').trim(),
  ncbiEmail: (process.env.NCBI_EMAIL || '').trim(),
  maxResults: intFromEnv('PUBMED_MAX_RESULTS', 10, 4, 15),
  citationAudit: process.env.CITATION_AUDIT === 'true',
  maxMessageLength: 1500,
  requestTimeoutMs: intFromEnv('LLM_TIMEOUT_MS', 90000, 10000, 180000),
  pubmedTimeoutMs: intFromEnv('PUBMED_TIMEOUT_MS', 25000, 5000, 60000),
  rateLimit: {
    windowMs: 10 * 60 * 1000,
    max: intFromEnv('RATE_LIMIT_MAX', 30, 1, 1000),
  },
};

export function assertConfig() {
  const problems = [];
  if (!config.apiKey) problems.push('API_KEY is missing from .env');
  if (!config.model) problems.push('LLM_MODEL is empty');
  return problems;
}
