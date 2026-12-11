import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

if (existsSync('.env')) process.loadEnvFile('.env')

const required = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`Missing ${name}. Copy .env.example to .env and fill it in.`)
  return value
}

const number = (name: string, fallback: number): number => {
  const raw = process.env[name]
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a number, got "${raw}"`)
  return parsed
}

export const config = {
  port: number('PORT', 8787),
  publicUrl: process.env.PUBLIC_URL ?? 'http://localhost:8787',
  coingeckoKey: required('COINGECKO_API_KEY'),
  jupiterKey: process.env.JUPITER_API_KEY || null,
  rpcUrl: process.env.RPC_URL || 'https://api.mainnet-beta.solana.com',
  firebaseServiceAccount: process.env.FIREBASE_SERVICE_ACCOUNT || null,
  adminToken: process.env.ADMIN_TOKEN || null,
  dataDir: resolve(process.env.DATA_DIR ?? 'data'),
  recordingsDir: resolve(process.env.RECORDINGS_DIR ?? '../recordings'),
  recorderEnabled: process.env.RECORDER_ENABLED === 'true',
  budgets: {
    daily: number('CREDIT_BUDGET_DAILY', 20_000),
    g2Daily: number('CREDIT_BUDGET_G2_DAILY', 4_000),
    recorderDaily: number('RECORDER_CREDIT_CAP_DAILY', 6_000),
  },
}

export type Config = typeof config
