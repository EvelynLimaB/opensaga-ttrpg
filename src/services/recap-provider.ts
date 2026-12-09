import { Config, parseRecapProviderSetting, RecapProviderSetting } from '../config';
import { RelayClient } from './relay-client';

/**
 * Provider abstraction for the campaign recap.
 *
 * Two modes:
 *  - `relay`: the existing companion service (`POST {RELAY_URL}/summarize`,
 *    `X-Relay-Token` header) through RelayClient, unchanged.
 *  - `openai`: one OpenAI-compatible adapter that serves Ollama, LM Studio,
 *    Groq, OpenRouter, Gemini and OpenAI (`POST {base}/chat/completions`).
 *
 * Errors never escape as fatal: callers treat a failed recap as a warning.
 */

export type RecapProviderKind = RecapProviderSetting;

export interface RecapCompletionRequest {
  system: string;
  prompt: string;
  maxTokens: number;
}

export interface RecapCompletion {
  text: string;
  truncated: boolean;
}

export interface RecapProvider {
  readonly kind: Exclude<RecapProviderKind, 'off'>;
  complete(request: RecapCompletionRequest): Promise<RecapCompletion>;
}

/** Minimal fetch surface, so tests can pass a fake without touching the network. */
export type RecapFetch = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface OpenAiCompatibleOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
  fetchImpl?: RecapFetch;
  maxAttempts?: number;
  /** Base delay; grows exponentially per attempt. */
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class RecapProviderHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'RecapProviderHttpError';
  }
}

/**
 * Resolve RECAP_PROVIDER. An unknown value is a configuration error (the old
 * behaviour silently disabled the ata); callers at boot turn this into a clear
 * failure before any recording starts.
 */
export function parseRecapProvider(raw: string | undefined): RecapProviderKind {
  return parseRecapProviderSetting(raw);
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function readCompletion(data: unknown): RecapCompletion {
  if (!data || typeof data !== 'object') {
    return { text: '', truncated: false };
  }

  const choices = (data as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return { text: '', truncated: false };
  }

  const choice = choices[0] as {
    message?: { content?: unknown };
    finish_reason?: unknown;
  };
  const content = choice.message?.content;

  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const value = (part as { text?: unknown }).text;
          if (typeof value === 'string') return value;
        }
        return '';
      })
      .join('');
  }

  return {
    text: text.trim(),
    truncated: choice.finish_reason === 'length',
  };
}

function readErrorDetail(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const error = (data as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return '';
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : '';
}

function isRetryable(error: unknown, attempt: number, maxAttempts: number): boolean {
  if (attempt >= maxAttempts) return false;
  if (error instanceof RecapProviderHttpError) {
    return error.status === 429 || error.status >= 500;
  }
  // Network failures and aborted requests (timeouts) are worth retrying.
  return true;
}

function describeError(error: unknown): string {
  if (error instanceof RecapProviderHttpError) return `HTTP ${error.status}`;
  if (error instanceof Error) return error.name || 'error';
  return 'error';
}

export function createRelayProvider(): RecapProvider {
  return {
    kind: 'relay',
    async complete(request) {
      const { text, truncated } = await RelayClient.summarize(
        request.system,
        request.prompt,
        request.maxTokens,
      );
      return { text, truncated };
    },
  };
}

export function createOpenAiCompatibleProvider(
  options: OpenAiCompatibleOptions,
): RecapProvider {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const endpoint = `${baseUrl}/chat/completions`;
  const fetchImpl: RecapFetch = options.fetchImpl ?? fetch;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const backoffMs = Math.max(0, options.backoffMs ?? 1000);
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.apiKey && options.apiKey.trim()) {
    headers.Authorization = `Bearer ${options.apiKey.trim()}`;
  }

  return {
    kind: 'openai',
    async complete(request) {
      const body = JSON.stringify({
        model: options.model,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.prompt },
        ],
        temperature: 0.2,
        max_tokens: request.maxTokens,
        stream: false,
      });

      let lastError: unknown;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), options.timeoutMs);

        try {
          const response = await fetchImpl(endpoint, {
            method: 'POST',
            headers,
            body,
            signal: controller.signal,
          });
          const data: unknown = await response.json().catch(() => null);

          if (!response.ok) {
            const detail = readErrorDetail(data);
            throw new RecapProviderHttpError(
              `recap provider HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
              response.status,
            );
          }

          return readCompletion(data);
        } catch (error) {
          lastError = error;
          if (!isRetryable(error, attempt, maxAttempts)) throw error;

          const delay = backoffMs * 2 ** (attempt - 1);
          console.warn(
            `[RecapProvider] openai attempt ${attempt}/${maxAttempts} failed ` +
              `(${describeError(error)}); retrying in ${delay}ms`,
          );
          await sleep(delay);
        } finally {
          clearTimeout(timer);
        }
      }

      throw lastError;
    },
  };
}

/**
 * Build the provider selected by RECAP_PROVIDER. Returns null when recaps are
 * disabled or the selected mode lacks credentials, so callers degrade quietly.
 */
export function createRecapProvider(fetchImpl?: RecapFetch): RecapProvider | null {
  const kind = parseRecapProvider(Config.RECAP_PROVIDER);

  if (kind === 'relay') {
    if (!RelayClient.isConfigured()) return null;
    return createRelayProvider();
  }

  if (kind === 'openai') {
    if (!Config.RECAP_BASE_URL || !Config.RECAP_MODEL) return null;
    return createOpenAiCompatibleProvider({
      baseUrl: Config.RECAP_BASE_URL,
      model: Config.RECAP_MODEL,
      apiKey: Config.RECAP_API_KEY,
      timeoutMs: Config.RECAP_TIMEOUT_MS,
      fetchImpl,
    });
  }

  return null;
}
