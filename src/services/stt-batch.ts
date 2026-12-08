import { wavHeader } from './wav-segments';

export type SttBatchProvider = 'deepgram' | 'local';

/** A timestamped utterance with no speaker attribution yet. */
export interface TimedSegment {
  start: number;
  end: number;
  text: string;
}

/**
 * One provider call for a bounded PCM range. The service owns chunking,
 * overlap trimming, speaker attribution and checkpoints; a transcriber only
 * turns PCM bytes into timestamped text offset by the range start.
 */
export interface BatchTranscriber {
  /** Provider + model + endpoint identity, mixed into checkpoint fingerprints. */
  readonly fingerprint: string;
  /** Human-readable provider name for logs. */
  readonly description: string;
  transcribe(pcm: Buffer, offsetSeconds: number): Promise<TimedSegment[]>;
}

/** `local` requires an explicit opt-in; anything else keeps the Deepgram path. */
export function resolveBatchProvider(value: string | undefined): SttBatchProvider {
  return (value || '').trim().toLowerCase() === 'local' ? 'local' : 'deepgram';
}

export class LocalTranscriptionError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'LocalTranscriptionError';
  }
}

export interface LocalTranscriberOptions {
  /** OpenAI-compatible API root, e.g. http://127.0.0.1:8000/v1. */
  baseUrl?: string;
  model?: string;
  /** Empty/undefined = autodetect. */
  language?: string;
  /** Empty/undefined = no Authorization header (a purely local server). */
  apiKey?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  initialBackoffMs?: number;
}

export const DEFAULT_WHISPER_BASE_URL = 'http://127.0.0.1:8000/v1';
export const DEFAULT_WHISPER_MODEL = 'whisper-1';
const DEFAULT_TIMEOUT_MS = 600_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_INITIAL_BACKOFF_MS = 1_000;

export interface WhisperFormOptions {
  model: string;
  language?: string;
}

/**
 * Multipart body for `POST {base}/audio/transcriptions`. The PCM range is
 * wrapped in a WAV container because OpenAI-compatible servers sniff the
 * format from the file itself.
 */
export function buildWhisperFormData(pcm: Buffer, options: WhisperFormOptions): FormData {
  const wav = Buffer.concat([wavHeader(pcm.length), pcm]);
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
  form.append('model', options.model);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  if (options.language) form.append('language', options.language);
  return form;
}

/**
 * Map a `verbose_json` response to timed segments, shifting every timestamp by
 * the chunk's absolute offset. Servers that omit `segments` still yield one
 * segment from the top-level `text`.
 */
export function parseVerboseJson(payload: unknown, offsetSeconds: number): TimedSegment[] {
  if (!payload || typeof payload !== 'object') {
    throw new LocalTranscriptionError('Local STT returned a non-object JSON payload');
  }

  const record = payload as { segments?: unknown; text?: unknown; duration?: unknown };
  const segments: TimedSegment[] = [];

  if (Array.isArray(record.segments)) {
    for (const raw of record.segments) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as { start?: unknown; end?: unknown; text?: unknown };
      const text = typeof entry.text === 'string' ? entry.text.trim() : '';
      if (!text) continue;
      const start = typeof entry.start === 'number' && Number.isFinite(entry.start) ? entry.start : 0;
      const rawEnd = typeof entry.end === 'number' && Number.isFinite(entry.end) ? entry.end : start;
      segments.push({
        start: start + offsetSeconds,
        end: Math.max(rawEnd, start) + offsetSeconds,
        text,
      });
    }

    if (segments.length > 0 || typeof record.text !== 'string') {
      return segments;
    }
  }

  const text = typeof record.text === 'string' ? record.text.trim() : '';
  if (!text) return segments;

  const duration = typeof record.duration === 'number' && Number.isFinite(record.duration)
    ? Math.max(record.duration, 0)
    : 0;
  return [{ start: offsetSeconds, end: offsetSeconds + duration, text }];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(statusCode: number | undefined): boolean {
  if (statusCode === undefined) return true; // network error / timeout
  return statusCode === 408 || statusCode === 429 || statusCode >= 500;
}

/**
 * Batch transcription through any OpenAI-compatible audio endpoint
 * (faster-whisper-server, whisper.cpp server, LocalAI, OpenAI, Groq).
 */
export class LocalBatchTranscriber implements BatchTranscriber {
  readonly fingerprint: string;
  readonly description: string;
  readonly endpoint: string;

  private readonly model: string;
  private readonly language?: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly initialBackoffMs: number;

  constructor(options: LocalTranscriberOptions = {}) {
    const baseUrl = (options.baseUrl || DEFAULT_WHISPER_BASE_URL).trim().replace(/\/+$/, '');
    this.model = (options.model || DEFAULT_WHISPER_MODEL).trim();
    this.language = options.language?.trim() || undefined;
    this.apiKey = options.apiKey?.trim() || '';
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
    this.initialBackoffMs = Math.max(0, options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS);

    this.endpoint = `${baseUrl}/audio/transcriptions`;
    this.description = `local OpenAI-compatible STT (${this.model} at ${baseUrl})`;
    this.fingerprint = `local:${baseUrl}:${this.model}:${this.language ?? 'auto'}`;
  }

  async transcribe(pcm: Buffer, offsetSeconds: number): Promise<TimedSegment[]> {
    let lastError: LocalTranscriptionError | null = null;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        const payload = await this.post(
          buildWhisperFormData(pcm, { model: this.model, language: this.language }),
        );
        return parseVerboseJson(payload, offsetSeconds);
      } catch (err) {
        const error = err instanceof LocalTranscriptionError
          ? err
          : new LocalTranscriptionError(
              `Local STT request failed: ${err instanceof Error ? err.message : String(err)}`,
            );
        lastError = error;

        if (attempt >= this.maxAttempts || !isRetryableStatus(error.statusCode)) {
          break;
        }
        await delay(this.initialBackoffMs * 2 ** (attempt - 1));
      }
    }

    throw lastError ?? new LocalTranscriptionError('Local STT request failed');
  }

  private async post(form: FormData): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers,
        body: form,
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = (await response.text()).slice(0, 300);
        throw new LocalTranscriptionError(
          `Local STT error ${response.status}: ${body}`,
          response.status,
        );
      }

      return response.json();
    } catch (err) {
      if (err instanceof LocalTranscriptionError) throw err;
      throw new LocalTranscriptionError(
        `Local STT request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
