import fs from 'fs';
import os from 'os';
import path from 'path';
import { validateConfigValues } from '../src/config';
import {
  LocalBatchTranscriber,
  buildWhisperFormData,
  parseVerboseJson,
  resolveBatchProvider,
} from '../src/services/stt-batch';
import { TranscriptionService, UserTrackInput } from '../src/services/transcription-service';
import { wavHeader } from '../src/services/wav-segments';

const BYTES_PER_SECOND = 48000 * 2 * 2;

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
  console.log(`  ok: ${message}`);
}

function expectThrow(fn: () => void, needle: string, message: string): void {
  try {
    fn();
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    assert(text.includes(needle), message);
    return;
  }
  throw new Error(`${message} (expected a throw)`);
}

function testWavHeader(): void {
  console.log('\n-- Test: WAV header wraps the PCM range --');
  const header = wavHeader(192000);

  assert(header.length === 44, 'WAV header is 44 bytes');
  assert(header.toString('ascii', 0, 4) === 'RIFF', 'RIFF magic is present');
  assert(header.readUInt32LE(4) === 192000 + 36, 'RIFF size covers header + data');
  assert(header.toString('ascii', 8, 12) === 'WAVE', 'WAVE magic is present');
  assert(header.toString('ascii', 12, 16) === 'fmt ', 'fmt chunk is present');
  assert(header.readUInt16LE(20) === 1, 'audio format is PCM');
  assert(header.readUInt16LE(22) === 2, 'channels = 2');
  assert(header.readUInt32LE(24) === 48000, 'sample rate = 48000');
  assert(header.readUInt32LE(28) === 48000 * 2 * 2, 'byte rate matches 48 kHz stereo 16-bit');
  assert(header.readUInt16LE(32) === 4, 'block align = 4');
  assert(header.readUInt16LE(34) === 16, 'bits per sample = 16');
  assert(header.toString('ascii', 36, 40) === 'data', 'data chunk is present');
  assert(header.readUInt32LE(40) === 192000, 'data size matches the PCM length');
}

async function testWhisperMultipart(): Promise<void> {
  console.log('\n-- Test: multipart body for /audio/transcriptions --');
  const pcm = Buffer.alloc(4800, 1);
  const form = buildWhisperFormData(pcm, { model: 'whisper-1', language: 'pt' });

  assert(form.get('model') === 'whisper-1', 'model field is set');
  assert(form.get('response_format') === 'verbose_json', 'verbose_json format is requested');
  assert(form.get('timestamp_granularities[]') === 'segment', 'segment timestamps are requested');
  assert(form.get('language') === 'pt', 'language is forwarded when configured');

  const file = form.get('file') as File;
  assert(file !== null && file.name === 'audio.wav', 'file part is named audio.wav');
  const bytes = Buffer.from(await file.arrayBuffer());
  assert(bytes.length === 44 + pcm.length, 'file part is WAV header + PCM');
  assert(bytes.toString('ascii', 0, 4) === 'RIFF', 'file part starts with a WAV header');

  const noLanguage = buildWhisperFormData(pcm, { model: 'whisper-1' });
  assert(noLanguage.get('language') === null, 'language is omitted when unset (autodetect)');
}

function testVerboseJsonParsing(): void {
  console.log('\n-- Test: verbose_json parsing and chunk offsets --');
  const parsed = parseVerboseJson({
    text: 'hello world',
    duration: 4.5,
    segments: [
      { start: 0, end: 1.5, text: ' hello ' },
      { start: 1.5, end: 4.5, text: 'world' },
    ],
  }, 30);
  assert(parsed.length === 2, 'each segment is mapped');
  assert(parsed[0].start === 30 && parsed[0].end === 31.5, 'first segment is shifted by the chunk offset');
  assert(parsed[1].start === 31.5 && parsed[1].end === 34.5, 'second segment is shifted by the chunk offset');
  assert(parsed[0].text === 'hello', 'segment text is trimmed');

  const fallback = parseVerboseJson({ text: 'only text', duration: 2 }, 10);
  assert(fallback.length === 1 && fallback[0].start === 10 && fallback[0].end === 12,
    'missing segments fall back to one segment from text + duration');

  const empty = parseVerboseJson({ text: '', segments: [] }, 5);
  assert(empty.length === 0, 'empty transcription yields no segments');
}

interface RecordedRequest {
  url: string;
  body: unknown;
  headers: Record<string, string>;
}

async function testLocalTranscriber(): Promise<void> {
  console.log('\n-- Test: local transcriber POSTs multipart and applies offsets --');
  const requests: RecordedRequest[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: String(input),
      body: init?.body,
      headers: (init?.headers as Record<string, string>) ?? {},
    });
    return new Response(JSON.stringify({
      text: 'ola',
      segments: [{ start: 0.25, end: 1.25, text: 'ola' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    const transcriber = new LocalBatchTranscriber({
      baseUrl: 'http://127.0.0.1:8000/v1/',
      model: 'whisper-1',
    });
    const segments = await transcriber.transcribe(Buffer.alloc(4800), 12.5);

    assert(requests.length === 1, 'one request per transcriber call');
    assert(requests[0].url === 'http://127.0.0.1:8000/v1/audio/transcriptions',
      'URL is {base}/audio/transcriptions with the trailing slash normalised');
    assert(requests[0].headers.Authorization === undefined, 'no Bearer header for a keyless local server');
    assert(requests[0].body instanceof FormData, 'body is multipart FormData');
    assert(segments[0].start === 12.75 && segments[0].end === 13.75,
      'segment timestamps are shifted by the chunk offset');

    const keyed = new LocalBatchTranscriber({
      baseUrl: 'https://api.example.test/v1',
      model: 'whisper-large-v3',
      apiKey: 'secret-key',
    });
    await keyed.transcribe(Buffer.alloc(4800), 0);
    assert(requests[1].headers.Authorization === 'Bearer secret-key', 'Bearer header is sent only when a key exists');
    assert(String(requests[1].url).startsWith('https://api.example.test/v1/audio/transcriptions'),
      'custom base URL is honoured');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testRetryWithBackoff(): Promise<void> {
  console.log('\n-- Test: local provider retries transient errors --');
  const originalFetch = globalThis.fetch;
  let calls = 0;

  globalThis.fetch = (async () => {
    calls += 1;
    if (calls === 1) {
      return new Response('overloaded', { status: 503 });
    }
    return new Response(JSON.stringify({ segments: [{ start: 0, end: 1, text: 'recovered' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const transcriber = new LocalBatchTranscriber({
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'whisper-1',
      initialBackoffMs: 0,
      maxAttempts: 3,
    });
    const segments = await transcriber.transcribe(Buffer.alloc(4800), 0);
    assert(calls === 2, 'a 503 is retried once');
    assert(segments.length === 1 && segments[0].text === 'recovered', 'retry returns the successful payload');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function testProviderSelection(): void {
  console.log('\n-- Test: provider selection --');
  assert(resolveBatchProvider('local') === 'local', 'local is selected explicitly');
  assert(resolveBatchProvider('  LOCAL ') === 'local', 'local is case/space insensitive');
  assert(resolveBatchProvider(undefined) === 'deepgram', 'unset defaults to deepgram');
  assert(resolveBatchProvider('deepgram') === 'deepgram', 'deepgram is the default path');
  assert(resolveBatchProvider('whisper') === 'deepgram', 'unknown values keep the Deepgram default');
}

async function testServiceUsesLocalAndCheckpoints(): Promise<void> {
  console.log('\n-- Test: TranscriptionService uses the local provider and only checkpoints successes --');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-local-'));
  const filePath = path.join(tmpDir, 'player-1.pcm');
  const progressDir = path.join(tmpDir, 'progress');
  fs.writeFileSync(filePath, Buffer.alloc(2 * BYTES_PER_SECOND));
  const sessionStart = 1_000_000;
  const track: UserTrackInput = {
    filePath,
    userId: 'player-1',
    speakerName: 'Kasane',
    startedAt: sessionStart,
  };

  const originalFetch = globalThis.fetch;
  let fail = true;
  const urls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    if (fail) {
      return new Response('server down', { status: 500 });
    }
    return new Response(JSON.stringify({
      segments: [{ start: 0.1, end: 0.4, text: 'local segment' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    const service = new TranscriptionService('', {
      provider: 'local',
      chunkSeconds: 1,
      overlapSeconds: 0,
      local: { baseUrl: 'http://127.0.0.1:8000/v1', maxAttempts: 1 },
    });

    let failed = false;
    try {
      await service.transcribeUserTracks([track], sessionStart, progressDir);
    } catch (err) {
      failed = String(err).includes('Local STT error 500');
    }
    assert(failed, 'provider failure surfaces as an error');
    assert(urls.every((url) => url.startsWith('http://127.0.0.1:8000/v1/audio/transcriptions')),
      'no Deepgram request is made in local mode');

    const progressEntries = fs.readdirSync(progressDir)
      .filter((name) => name.startsWith('v1-'))
      .flatMap((name) => fs.readdirSync(path.join(progressDir, name)))
      .filter((name) => name.endsWith('.json'));
    assert(progressEntries.length === 0, 'a failed provider call writes no checkpoint');

    fail = false;
    const result = await service.transcribeUserTracks([track], sessionStart, progressDir);
    assert(result.segments.length === 2, 'each one-second block contributes a segment after recovery');
    assert(result.segments.every((segment) => segment.speaker === 'Kasane'), 'speaker attribution still comes from the timeline');
    assert(Math.abs(result.segments[0].start - 0.1) < 0.001, 'local segment timestamps keep the track offset');

    const saved = fs.readdirSync(progressDir)
      .filter((name) => name.startsWith('v1-'))
      .flatMap((name) => fs.readdirSync(path.join(progressDir, name)))
      .filter((name) => name.endsWith('.json'));
    assert(saved.length === 2, 'checkpoints are written only after successful calls');
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testFingerprintSeparatesProviders(): Promise<void> {
  console.log('\n-- Test: checkpoints are provider-scoped --');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-fingerprint-'));
  const filePath = path.join(tmpDir, 'player-2.pcm');
  const progressDir = path.join(tmpDir, 'progress');
  fs.writeFileSync(filePath, Buffer.alloc(1 * BYTES_PER_SECOND));
  const sessionStart = 2_000_000;
  const track: UserTrackInput = {
    filePath,
    userId: 'player-2',
    speakerName: 'Shiki',
    startedAt: sessionStart,
  };

  const originalFetch = globalThis.fetch;
  let deepgramCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).startsWith('https://api.deepgram.com/')) {
      deepgramCalls += 1;
      return new Response(JSON.stringify({
        results: { utterances: [{ start: 0.2, end: 0.6, transcript: 'deepgram segment' }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      segments: [{ start: 0.2, end: 0.6, text: 'local segment' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  try {
    const local = new TranscriptionService('', {
      provider: 'local',
      chunkSeconds: 60,
      overlapSeconds: 0,
      local: { baseUrl: 'http://127.0.0.1:8000/v1', maxAttempts: 1 },
    });
    await local.transcribeUserTracks([track], sessionStart, progressDir);

    const deepgram = new TranscriptionService('test-key', {
      provider: 'deepgram',
      chunkSeconds: 60,
      overlapSeconds: 0,
    });
    await deepgram.transcribeUserTracks([track], sessionStart, progressDir);

    assert(deepgramCalls === 1, 'a Deepgram run does not reuse the local checkpoint');
    const fingerprintDirs = fs.readdirSync(progressDir).filter((name) => name.startsWith('v1-'));
    assert(fingerprintDirs.length === 2, 'local and Deepgram checkpoints live in different directories');
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testValidateConfig(): void {
  console.log('\n-- Test: validateConfig only requires Deepgram when in use --');
  const base = {
    discordTokens: ['token'],
    discordClientId: 'client-id',
    deepgramApiKey: '',
    sttLiveProvider: 'off' as const,
    sttBatchProvider: 'local' as const,
  };

  validateConfigValues(base);
  assert(true, 'off + local passes without DEEPGRAM_API_KEY');

  expectThrow(
    () => validateConfigValues({ ...base, sttLiveProvider: 'deepgram' }),
    'STT_LIVE_PROVIDER=deepgram',
    'live=deepgram without a key fails and names the live provider',
  );
  expectThrow(
    () => validateConfigValues({ ...base, sttBatchProvider: 'deepgram' }),
    'STT_BATCH_PROVIDER=deepgram',
    'batch=deepgram without a key fails and names the batch provider',
  );
  expectThrow(
    () => validateConfigValues({ ...base, sttLiveProvider: 'deepgram', sttBatchProvider: 'deepgram' }),
    'STT_LIVE_PROVIDER=deepgram (live captions) and STT_BATCH_PROVIDER=deepgram (final transcription)',
    'both Deepgram providers are reported together',
  );

  validateConfigValues({
    ...base,
    sttLiveProvider: 'deepgram',
    sttBatchProvider: 'deepgram',
    deepgramApiKey: 'key',
  });
  assert(true, 'Deepgram providers pass when the key is present');

  expectThrow(
    () => validateConfigValues({ ...base, discordTokens: [] }),
    'DISCORD_TOKENS',
    'Discord credentials are still required',
  );
}

async function main(): Promise<void> {
  testWavHeader();
  await testWhisperMultipart();
  testVerboseJsonParsing();
  await testLocalTranscriber();
  await testRetryWithBackoff();
  testProviderSelection();
  await testServiceUsesLocalAndCheckpoints();
  await testFingerprintSeparatesProviders();
  testValidateConfig();
  console.log('\nAll batch STT tests passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
