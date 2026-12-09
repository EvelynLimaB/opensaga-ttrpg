import { config } from 'dotenv';
import path from 'path';

// Load .env from project root (ignored in production if not present)
config({ path: path.join(__dirname, '..', '.env') });

// Comma-separated bot tokens. tokens[0] is the "primary" (slash commands,
// delivery, member resolution — and it can record too). Additional tokens are
// voice-only recorder identities. Number of tokens = max concurrent
// recordings per server. Falls back to the legacy single DISCORD_TOKEN.
const tokens = (process.env.DISCORD_TOKENS || process.env.DISCORD_TOKEN || '')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean);

const recordMeetingNames = (process.env.RECORD_MEETING_NAMES || 'UNNAMED-MEETING')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean);
if (recordMeetingNames.length === 0) recordMeetingNames.push('UNNAMED-MEETING');

const characterDmUserIds = (process.env.CHARACTER_DM_USER_IDS || '')
  .split(',')
  .map((t) => t.trim())
  .filter(Boolean);

const characterDefinitionsRaw =
  process.env.CHARACTER_DEFINITIONS ||
  'Kasane:E74C3C,Shiki:F1C40F,Conrad:000000,Guava:E67E22,Arsene:3498DB,Mello:795548,NPC:2ECC71';

const characterDefinitions = characterDefinitionsRaw
  .split(',')
  .map((entry) => {
    const [nameRaw, colorRaw] = entry.split(':', 2);
    const name = nameRaw?.trim() || '';
    const color = colorRaw?.trim().replace(/^#/, '') || '';

    if (!name || !/^[0-9A-Fa-f]{6}$/.test(color)) {
      return null;
    }

    return {
      name,
      color: `#${color.toUpperCase()}`,
    };
  })
  .filter(
    (entry): entry is { name: string; color: string } =>
      entry !== null,
  );

export type SttLiveProvider = 'deepgram' | 'off';
export type SttBatchProvider = 'deepgram' | 'local';

function parseSttLiveProvider(value: string | undefined): SttLiveProvider {
  const normalized = (value || '').trim().toLowerCase();
  if (normalized === 'off') return 'off';
  if (normalized && normalized !== 'deepgram') {
    console.warn(`[Config] Unknown STT_LIVE_PROVIDER "${value}"; falling back to deepgram.`);
  }
  return 'deepgram';
}

function parseSttBatchProvider(value: string | undefined): SttBatchProvider {
  const normalized = (value || '').trim().toLowerCase();
  if (normalized === 'local') return 'local';
  if (normalized && normalized !== 'deepgram') {
    console.warn(`[Config] Unknown STT_BATCH_PROVIDER "${value}"; falling back to deepgram.`);
  }
  return 'deepgram';
}

export type RecapProviderSetting = 'off' | 'relay' | 'openai';

/**
 * Validate RECAP_PROVIDER. Unlike the STT providers above, an unknown recap
 * value is an error: silently disabling the ata was the bug this guards.
 * `openai-compatible` is kept as an alias for backwards compatibility.
 */
export function parseRecapProviderSetting(
  raw: string | undefined,
): RecapProviderSetting {
  const value = (raw || '').trim().toLowerCase();
  if (value === '' || value === 'off') return 'off';
  if (value === 'relay') return 'relay';
  if (value === 'openai' || value === 'openai-compatible') return 'openai';
  throw new Error(
    `Invalid RECAP_PROVIDER "${raw}"; expected one of: off|relay|openai.`,
  );
}

/**
 * Parse a positive integer env var. `parseInt` alone accepts "abc" as NaN,
 * which then poisons Math.max/Math.min downstream; fall back to the default
 * and say so.
 */
export function parsePositiveInt(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value.trim());
  if (!Number.isInteger(parsed) || parsed <= 0) {
    console.warn(
      `[Config] Invalid ${name} "${value}"; expected a positive integer. Using default ${fallback}.`,
    );
    return fallback;
  }
  return parsed;
}

export const Config = {
  DISCORD_TOKENS: tokens,
  // Primary token — kept so existing single-token call sites
  // (register-commands.ts, index.ts) stay unchanged.
  DISCORD_TOKEN: tokens[0] ?? '',
  DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID!,
  // Only required when a provider below is set to deepgram.
  DEEPGRAM_API_KEY: process.env.DEEPGRAM_API_KEY || '',
  // Live captions: deepgram (WebSocket) or off (recording/final STT continue).
  STT_LIVE_PROVIDER: parseSttLiveProvider(process.env.STT_LIVE_PROVIDER),
  // Final batch transcription: deepgram or a local OpenAI-compatible server.
  STT_BATCH_PROVIDER: parseSttBatchProvider(process.env.STT_BATCH_PROVIDER),
  // OpenAI-compatible audio endpoint used when STT_BATCH_PROVIDER=local.
  WHISPER_BASE_URL: (process.env.WHISPER_BASE_URL || 'http://127.0.0.1:8000/v1').trim(),
  WHISPER_MODEL: (process.env.WHISPER_MODEL || 'whisper-1').trim(),
  // Empty = no Authorization header (purely local server).
  WHISPER_API_KEY: process.env.WHISPER_API_KEY || '',
  // Empty = autodetect.
  WHISPER_LANGUAGE: (process.env.WHISPER_LANGUAGE || '').trim(),
  // Display name used in health-check alerts.
  BOT_NAME: process.env.BOT_NAME || 'OpenSaga',
  // Meeting names offered by /record's name option. Date is appended automatically.
  RECORD_MEETING_NAMES: recordMeetingNames,
  RECORDINGS_DIR: process.env.RECORDINGS_DIR || path.join(__dirname, '..', 'recordings'),
  // User to DM when a startup health check fails (optional).
  ALERT_DISCORD_USER_ID: process.env.ALERT_DISCORD_USER_ID || '',
  // Campaign recap ("ata") provider: off | relay | openai.
  //  - relay: the companion HTTP service below (X-Relay-Token header);
  //  - openai: any OpenAI-compatible endpoint (Ollama, LM Studio, Groq,
  //    OpenRouter, Gemini, OpenAI). `off` (default) disables the ata entirely.
  RECAP_PROVIDER: (process.env.RECAP_PROVIDER || 'off').trim().toLowerCase(),
  // Base URL for the openai-compatible provider. The bot posts to
  // `{RECAP_BASE_URL}/chat/completions`; the default is a local Ollama.
  RECAP_BASE_URL: process.env.RECAP_BASE_URL || 'http://localhost:11434/v1',
  // Model name for the openai-compatible provider. Empty => provider disabled.
  RECAP_MODEL: process.env.RECAP_MODEL || '',
  // Bearer key for hosted OpenAI-compatible providers. Empty => no auth header
  // (local Ollama/LM Studio). Never logged.
  RECAP_API_KEY: process.env.RECAP_API_KEY || '',
  // Language of the ata's prose (headings stay fixed).
  RECAP_LANGUAGE: process.env.RECAP_LANGUAGE || 'pt-BR',
  // Max characters per map/reduce input; larger transcripts are chunked.
  RECAP_MAX_CHARS: parsePositiveInt(process.env.RECAP_MAX_CHARS, 12000, 'RECAP_MAX_CHARS'),
  // Per-request timeout for the recap provider.
  RECAP_TIMEOUT_MS: parsePositiveInt(process.env.RECAP_TIMEOUT_MS, 120000, 'RECAP_TIMEOUT_MS'),
  // Relay service used by the `relay` recap provider. If RELAY_TOKEN is unset
  // the bot still records and transcribes; the ata is simply skipped.
  RELAY_URL: process.env.RELAY_URL || 'http://127.0.0.1:8787',
  RELAY_TOKEN: process.env.RELAY_TOKEN || '',
  // Number of days to keep raw audio files (.pcm, .wav) before auto-cleanup.
  // Set to 0 (default) to disable deletion entirely. Use a positive value only
  // after configuring and verifying an independent backup/archive policy.
  RECORDING_RETENTION_DAYS: parseInt(process.env.RECORDING_RETENTION_DAYS || '0', 10),
  // Minutes of silence (no opus packets from any user) before the bot
  // auto-leaves the voice channel. Generous default (20 min) to accommodate
  // study-group silent reading periods. Set to 0 to disable.
  SILENCE_TIMEOUT_MINUTES: parseInt(process.env.SILENCE_TIMEOUT_MINUTES || '20', 10),
  // Optional override for where standing-call schedules are persisted.
  // Defaults to ./data/schedules.json (managed via the /schedule command).
  SCHEDULES_FILE: process.env.SCHEDULES_FILE || '',
  // Optional override for where per-guild /record grants are persisted.
  // Defaults to ./data/record-permissions.json (managed via /record-access).
  RECORD_PERMISSIONS_FILE: process.env.RECORD_PERMISSIONS_FILE || '',
  SUMMARY_CHANNELS_FILE: process.env.SUMMARY_CHANNELS_FILE || '',
  // Optional override for where per-guild DM/Narrator settings are persisted.
  // Defaults to ./data/dm-settings.json (managed via /dm).
  DM_SETTINGS_FILE: process.env.DM_SETTINGS_FILE || '',
  // Optional override for where each player's default character is persisted.
  // Defaults to ./data/player-characters.json. This is a preference (picked
  // from the live panel); the per-session pick still wins while recording.
  PLAYER_CHARACTERS_FILE: process.env.PLAYER_CHARACTERS_FILE || '',
  // Optional override for where characters created at runtime (control bridge
  // `add`/`create`) are persisted. Defaults to ./data/characters.json.
  // Global to the process, not per guild: one bot instance, one campaign.
  CHARACTERS_FILE: process.env.CHARACTERS_FILE || '',
  // Live RPG character presentation. Empty = feature disabled.
  CHARACTER_DM_USER_IDS: characterDmUserIds,
  // Control bridge: a trusted local app posts HMAC-signed commands to a private
  // channel so the GM can switch labels with a hotkey without Discord latency.
  // Both are OPTIONAL: /pair provisions the private channel when
  // CONTROL_CHANNEL_ID is unset, and a missing CONTROL_SECRET is generated at
  // boot into data/control-secret. Set either one only to override.
  CONTROL_CHANNEL_ID: process.env.CONTROL_CHANNEL_ID || '',
  CONTROL_SECRET: process.env.CONTROL_SECRET || '',
  // Discord text channels used by live RPG presentation. Names are configurable.
  LIVE_CAPTIONS_CHANNEL_NAME: process.env.LIVE_CAPTIONS_CHANNEL_NAME || 'legendas',
  TRANSCRIPT_CHANNEL_NAME: process.env.TRANSCRIPT_CHANNEL_NAME || 'transcrição',
  CHARACTER_DEFINITIONS:
    characterDefinitions.length > 0
      ? characterDefinitions
      : [
          { name: 'Kasane', color: '#E74C3C' },
          { name: 'Shiki', color: '#F1C40F' },
          { name: 'Conrad', color: '#000000' },
          { name: 'Guava', color: '#E67E22' },
          { name: 'Arsene', color: '#3498DB' },
          { name: 'Mello', color: '#795548' },
          { name: 'NPC', color: '#2ECC71' },
        ],
};

export interface ConfigValidationInput {
  discordTokens: string[];
  discordClientId: string;
  deepgramApiKey: string;
  sttLiveProvider: SttLiveProvider;
  sttBatchProvider: SttBatchProvider;
}

/**
 * Pure validation so the conditional Deepgram requirement can be tested
 * without mutating the process environment.
 */
export function validateConfigValues(input: ConfigValidationInput): void {
  const missing: string[] = [];
  if (input.discordTokens.length === 0) missing.push('DISCORD_TOKENS (or DISCORD_TOKEN)');
  if (!input.discordClientId) missing.push('DISCORD_CLIENT_ID');

  const deepgramUsers: string[] = [];
  if (input.sttLiveProvider === 'deepgram') {
    deepgramUsers.push('STT_LIVE_PROVIDER=deepgram (live captions)');
  }
  if (input.sttBatchProvider === 'deepgram') {
    deepgramUsers.push('STT_BATCH_PROVIDER=deepgram (final transcription)');
  }
  if (!input.deepgramApiKey && deepgramUsers.length > 0) {
    missing.push(`DEEPGRAM_API_KEY (required by ${deepgramUsers.join(' and ')})`);
  }

  if (missing.length > 0) {
    throw new Error(`Missing required env vars: ${missing.join(', ')}`);
  }
}

export function validateConfig() {
  validateConfigValues({
    discordTokens: Config.DISCORD_TOKENS,
    discordClientId: Config.DISCORD_CLIENT_ID || '',
    deepgramApiKey: Config.DEEPGRAM_API_KEY,
    sttLiveProvider: Config.STT_LIVE_PROVIDER,
    sttBatchProvider: Config.STT_BATCH_PROVIDER,
  });

  const recapProvider = parseRecapProviderSetting(Config.RECAP_PROVIDER);

  // A selected recap provider without credentials is not fatal: recording and
  // transcription continue, but the ata will be skipped. Say so at boot and
  // again in the delivery message (see WorkerManager).
  if (recapProvider === 'relay' && (!Config.RELAY_TOKEN || !Config.RELAY_URL)) {
    console.warn(
      '[Config] RECAP_PROVIDER=relay but RELAY_TOKEN and/or RELAY_URL is not set; ' +
        'campaign recaps will be skipped. Recording and transcription continue.',
    );
  }
  if (recapProvider === 'openai' && (!Config.RECAP_BASE_URL || !Config.RECAP_MODEL)) {
    console.warn(
      '[Config] RECAP_PROVIDER=openai but RECAP_BASE_URL and/or RECAP_MODEL is not set; ' +
        'campaign recaps will be skipped. Recording and transcription continue.',
    );
  }
}
