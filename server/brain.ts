import fs from 'node:fs';
import path from 'node:path';
import type { CliEngineId, Provider } from '../shared/types';

// A custom provider can be the brain of any engine. This file turns one
// provider row (name, base URL, key, model) into the settings each CLI wants:
// an environment for Claude Code, a config file for Codex, a provider block for
// OpenCode, and a profile overlay for the DeepSeek Harness.
//
// The key is never on a command line. Each CLI reads it from the environment as
// FLOCK_PROVIDER_KEY, and the config files only name that variable.

export const PROVIDER_KEY_ENV = 'FLOCK_PROVIDER_KEY';

/** One provider, ready for a turn. */
export interface TurnProvider {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  wire: 'openai' | 'anthropic';
  vision: boolean;
}

export function toTurnProvider(provider: Provider, model?: string): TurnProvider {
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: String(provider.baseUrl || '').replace(/\/+$/, ''),
    model: (model || provider.model || '').trim(),
    wire: provider.wire === 'anthropic' ? 'anthropic' : 'openai',
    vision: provider.vision !== false,
  };
}

const esc = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const quoted = (value: string) => `"${esc(value)}"`;

function writeFileSafe(file: string, body: string): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * The environment for one turn through a custom provider. Claude Code needs
 * its own variable names; every engine needs the key under one shared name.
 */
export function providerEnv(engine: CliEngineId, provider: TurnProvider, apiKey: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { [PROVIDER_KEY_ENV]: apiKey || '' };
  if (engine === 'claude') {
    env.ANTHROPIC_BASE_URL = provider.baseUrl;
    env.ANTHROPIC_AUTH_TOKEN = apiKey || '';
    env.ANTHROPIC_API_KEY = apiKey || '';
    env.ANTHROPIC_MODEL = provider.model;
    env.ANTHROPIC_SMALL_FAST_MODEL = provider.model;
    env.ANTHROPIC_DEFAULT_SONNET_MODEL = provider.model;
    env.ANTHROPIC_DEFAULT_OPUS_MODEL = provider.model;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL = provider.model;
  }
  return env;
}

/** Codex reads its provider from `config.toml` inside CODEX_HOME. */
export function writeCodexProvider(configDir: string, provider: TurnProvider): boolean {
  const body = [
    '# Written by Flock: this account talks to your own endpoint.',
    `model = ${quoted(provider.model)}`,
    `model_provider = "flock"`,
    'model_reasoning_effort = "medium"',
    '',
    '[model_providers.flock]',
    `name = ${quoted(provider.name)}`,
    `base_url = ${quoted(provider.baseUrl)}`,
    `env_key = ${quoted(PROVIDER_KEY_ENV)}`,
    `wire_api = ${quoted(provider.wire === 'anthropic' ? 'anthropic' : 'chat')}`,
    '',
  ].join('\n');
  return writeFileSafe(path.join(configDir, 'config.toml'), body);
}

/** OpenCode reads providers from `opencode.json` inside its config home. */
export function writeOpencodeProvider(configHome: string, provider: TurnProvider): boolean {
  const body = {
    $schema: 'https://opencode.ai/config.json',
    provider: {
      flock: {
        npm: provider.wire === 'anthropic' ? '@ai-sdk/anthropic' : '@ai-sdk/openai-compatible',
        name: provider.name,
        options: {
          baseURL: provider.baseUrl,
          apiKey: `{env:${PROVIDER_KEY_ENV}}`,
        },
        models: {
          [provider.model]: { name: provider.model },
        },
      },
    },
  };
  return writeFileSafe(path.join(configHome, 'opencode', 'opencode.json'), `${JSON.stringify(body, null, 2)}\n`);
}

/**
 * The DeepSeek Harness takes its brain from the profile. A patch overlay turns
 * the shipped DeepSeek route off and adds a pi-ai route that points at the
 * custom endpoint. The wire name is pi-ai's own spelling.
 */
export function writeDeepseekProvider(configDir: string, provider: TurnProvider): string | null {
  const file = path.join(configDir, 'flock-provider.yml');
  const body = [
    '# Written by Flock: a custom OpenAI-compatible endpoint as the brain.',
    '- id: llm-deepseek',
    '  disabled: true',
    '- id: llm-deepseek-account',
    '  disabled: true',
    '- id: llm-pi-ai',
    "  name: '@deepseek-ai/dsh-llm-pi-ai'",
    '  config:',
    '    providers:',
    '      flock:',
    `        displayName: ${quoted(provider.name)}`,
    `        apiKeyEnv: ${PROVIDER_KEY_ENV}`,
    `        api: ${quoted(provider.wire === 'anthropic' ? 'anthropic-messages' : 'openai-completions')}`,
    `        baseURL: ${quoted(provider.baseUrl)}`,
    '        models:',
    `          - id: ${quoted(provider.model)}`,
    `        defaultInput:${provider.vision ? '' : ' [text]'}`,
    ...(provider.vision ? ['          - text', '          - image'] : []),
    '- id: agent-default-model',
    '  config:',
    '    provider: flock',
    `    model: ${quoted(provider.model)}`,
    '',
  ].join('\n');
  return writeFileSafe(file, body) ? file : null;
}

/**
 * The model string the CLI must ask for. OpenCode wants the provider in front
 * of the model id, the others take the plain id.
 */
export function providerModel(engine: CliEngineId, provider: TurnProvider): string {
  return engine === 'opencode' ? `flock/${provider.model}` : provider.model;
}
