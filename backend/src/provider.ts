import OpenAI from 'openai';
import { randomUUID } from 'crypto';
import { homedir } from 'os';
import { join } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';

// ── Types ──────────────────────────────────────────
export interface ProviderConfig {
  id: string;
  name: string;
  baseURL: string;
  apiKey: string;
  selectedModel: string;
  models: string[];
}

interface InternalProvider {
  config: ProviderConfig;
  client: OpenAI;
}

// Some provider gateways (WAF/Cloudflare) block the OpenAI SDK's default
// `User-Agent: OpenAI/JS ...` header, returning 403 "Your request was blocked".
// Override it with a neutral UA so requests pass through.
const NEUTRAL_HEADERS = { 'User-Agent': 'ElosAgent/1.0' };

/** Create an OpenAI client with a neutral User-Agent (avoids WAF blocks). */
function makeClient(baseURL: string, apiKey: string): OpenAI {
  return new OpenAI({
    baseURL: baseURL.replace(/\/$/, ''),
    apiKey,
    dangerouslyAllowBrowser: false,
    defaultHeaders: NEUTRAL_HEADERS,
    // The SDK retries 408/409/429/5xx twice by default. ElosAgent runs its own
    // classified retry policy (see llmerror.ts), and two schedules stacked
    // multiply: 4 of our attempts x 3 SDK tries = up to 12 requests, with the
    // real elapsed time bearing no relation to the back-off we advertise — and
    // with the SDK silently retrying billing failures we would rather fail fast.
    // One policy, in one place.
    maxRetries: 0,
  });
}

// ── State ──────────────────────────────────────────
const providers = new Map<string, InternalProvider>();
let activeProviderId: string | null = null;

// ── Persistence ────────────────────────────────────
const CONFIG_DIR = join(homedir(), '.elosagent');
const CONFIG_FILE = join(CONFIG_DIR, 'providers.json');

function persist(): void {
  try {
    if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
    const data = {
      activeProviderId,
      providers: Array.from(providers.values()).map(p => p.config),
    };
    writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.error('[provider] persist failed:', err);
  }
}

/** Load persisted providers at startup. Recreates OpenAI clients. */
export function loadPersisted(): void {
  try {
    if (!existsSync(CONFIG_FILE)) return;
    const data = JSON.parse(readFileSync(CONFIG_FILE, 'utf-8')) as {
      activeProviderId: string | null;
      providers: ProviderConfig[];
    };
    for (const config of data.providers) {
      const client = makeClient(config.baseURL, config.apiKey);
      providers.set(config.id, { config, client });
    }
    activeProviderId = data.activeProviderId;
    console.log(`[provider] loaded ${providers.size} provider(s) from ${CONFIG_FILE}`);
  } catch (err) {
    console.error('[provider] load failed:', err);
  }
}

// ── API ────────────────────────────────────────────

/** Add or update a provider. Returns the updated config (with fetched models). */
export async function upsertProvider(cfg: {
  id?: string;
  name: string;
  baseURL: string;
  apiKey: string;
}): Promise<ProviderConfig> {
  const id = cfg.id || randomUUID().slice(0, 8);

  // Create client & fetch models
  const client = makeClient(cfg.baseURL, cfg.apiKey);

  let models: string[] = [];
  try {
    const res = await fetch(`${cfg.baseURL.replace(/\/$/, '')}/models`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
    });
    if (res.ok) {
      const data = await res.json() as { data: Array<{ id: string }> };
      models = data.data.map(m => m.id).sort();
    }
  } catch { /* models not available — that's ok */ }

  const config: ProviderConfig = {
    id,
    name: cfg.name,
    baseURL: cfg.baseURL,
    apiKey: cfg.apiKey,
    selectedModel: models[0] || '',
    models,
  };

  providers.set(id, { config, client });

  // Auto-activate if first provider
  if (!activeProviderId) activeProviderId = id;

  persist();
  return config;
}

export function listProviders(): ProviderConfig[] {
  return Array.from(providers.values()).map(p => ({
    ...p.config,
    apiKey: maskKey(p.config.apiKey), // mask for display
  }));
}

export function getProvider(id: string): ProviderConfig | undefined {
  const p = providers.get(id);
  if (!p) return undefined;
  return { ...p.config, apiKey: maskKey(p.config.apiKey) };
}

export function deleteProvider(id: string): boolean {
  const ok = providers.delete(id);
  if (activeProviderId === id) activeProviderId = providers.size > 0 ? Array.from(providers.keys())[0] : null;
  persist();
  return ok;
}

export function activateProvider(id: string): boolean {
  if (!providers.has(id)) return false;
  activeProviderId = id;
  persist();
  return true;
}

export function setModel(id: string, model: string): boolean {
  const p = providers.get(id);
  if (!p) return false;
  p.config.selectedModel = model;
  persist();
  return true;
}

export function getClient(id?: string): OpenAI {
  const targetId = id || activeProviderId;
  if (!targetId) throw new Error('No provider configured');
  const p = providers.get(targetId);
  if (!p) throw new Error(`Provider ${targetId} not found`);
  return p.client;
}

export function getActiveProvider(): ProviderConfig | null {
  if (!activeProviderId) return null;
  const p = providers.get(activeProviderId);
  if (!p) return null;
  return { ...p.config, apiKey: maskKey(p.config.apiKey) };
}

export function isConfigured(): boolean {
  return providers.size > 0 && activeProviderId !== null;
}

// ── Helpers ────────────────────────────────────────
function maskKey(key: string): string {
  if (key.length <= 8) return '***';
  return key.slice(0, 4) + '...' + key.slice(-4);
}
