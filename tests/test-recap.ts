import {
  chunkCues,
  formatCue,
  groupTextFragments,
  parseSrt,
  renderCues,
} from '../src/services/recap-chunking';
import {
  assembleRecap,
  buildFinalSystemPrompt,
  buildFinalUserPrompt,
  buildMapSystemPrompt,
  recapSchema,
  RECAP_SECTIONS,
} from '../src/services/recap-prompt';
import {
  createOpenAiCompatibleProvider,
  parseRecapProvider,
  RecapCompletion,
  RecapCompletionRequest,
  RecapProvider,
  RecapProviderHttpError,
} from '../src/services/recap-provider';
import { RecapService } from '../src/services/recap-service';
import {
  buildRecapShort,
  chunkDiscordText,
} from '../src/services/recap-format';
import { buildValidationFeedback, validateRecap } from '../src/services/recap-validate';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function srtFor(lines: string[]): string {
  return lines
    .map((text, index) => {
      const seq = String(index + 1);
      const start = `00:00:${String(index).padStart(2, '0')},000`;
      const end = `00:00:${String(index).padStart(2, '0')},900`;
      return `${seq}\n${start} --> ${end}\n${text}`;
    })
    .join('\n\n');
}

async function testChunking(): Promise<void> {
  const lines = Array.from({ length: 40 }, (_, index) =>
    `[Kasane] Fala ${index}: o grupo atravessa o corredor e encontra uma porta trancada.`,
  );
  const srt = srtFor(lines);
  const cues = parseSrt(srt);
  assert(cues.length === lines.length, `parsed ${cues.length} cues, expected ${lines.length}`);
  assert(cues[0].text.includes('Fala 0'), 'first cue text lost');

  const maxChars = 280;
  const chunks = chunkCues(cues, maxChars, 1);
  assert(chunks.length > 1, 'small limit should produce multiple chunks');

  // Every cue in every chunk is a complete original cue — no utterance split.
  const seen = new Set<number>();
  for (const chunk of chunks) {
    for (const cue of chunk) {
      const original = cues.find((entry) => entry.index === cue.index);
      assert(original !== undefined, `cue ${cue.index} not from the source`);
      assert(original!.text === cue.text, `cue ${cue.index} text was altered`);
      seen.add(cue.index);
    }

    if (chunk.length > 1) {
      const rendered = renderCues(chunk);
      assert(
        rendered.length <= maxChars,
        `multi-cue chunk is ${rendered.length} chars (limit ${maxChars})`,
      );
    }
  }
  assert(seen.size === cues.length, 'chunking dropped cues');

  // Overlap: each chunk after the first repeats the previous chunk's last cue.
  for (let index = 1; index < chunks.length; index++) {
    const previousLast = chunks[index - 1][chunks[index - 1].length - 1].index;
    assert(
      chunks[index][0].index === previousLast,
      `chunk ${index} does not overlap the previous chunk`,
    );
  }

  // A single cue longer than the limit stays alone and intact.
  const longText = `[Mello] ${'palavra '.repeat(60)}fim.`;
  const longSrt = srtFor(['[Kasane] Curta.', longText, '[Shiki] Outra.']);
  const longCues = parseSrt(longSrt);
  const longChunks = chunkCues(longCues, 100, 0);
  const longChunk = longChunks.find((chunk) => chunk.some((cue) => cue.text === longText));
  assert(longChunk !== undefined, 'oversized cue disappeared');
  assert(longChunk!.length === 1, 'oversized cue must stay in its own chunk');
  assert(longChunk![0].text === longText, 'oversized cue must not be truncated');

  // Notes grouping keeps order and never merges past the budget when avoidable.
  const notes = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
  const groups = groupTextFragments(notes, 90);
  assert(groups.length === 2, `expected 2 note groups, got ${groups.length}`);
  assert(groups[0].join('') === 'a'.repeat(40) + 'b'.repeat(40), 'groups reordered notes');

  // Tolerant parsing: a block without a timing line is appended, not dropped.
  const weird = '1\n00:00:00,000 --> 00:00:01,000\n[Kasane] oi\n\nlinha solta sem tempo';
  const weirdCues = parseSrt(weird);
  assert(weirdCues.length === 1, 'stray block must not create a cue');
  assert(weirdCues[0].text.includes('linha solta'), 'stray block must be kept as text');

  console.log('✅ recap chunking: boundaries, overlap and oversized cues');
}

function testPrompts(): void {
  const schema = recapSchema('Maldição da Casa');
  const required = [
    '# Maldição da Casa - Resumo da sessão',
    '## Resumo geral',
    '## Acontecimentos da sessão',
    '### 1. {cena}',
    '## NPCs e informações importantes',
    '### {NPC}',
    '## Destaques dos personagens',
    '### {Personagem}',
    '## Situação ao final da sessão',
    '## Pontos incertos',
    '## Nota sobre a transcrição',
  ];
  for (const heading of required) {
    assert(schema.includes(heading), `schema missing heading ${heading}`);
  }

  const order = required.map((heading) => schema.indexOf(heading));
  for (let index = 1; index < order.length; index++) {
    assert(order[index] > order[index - 1], 'schema headings are out of order');
  }

  const finalPrompt = buildFinalUserPrompt({
    campaign: 'Maldição da Casa',
    language: 'pt-BR',
    participants: ['Kasane', 'Mello'],
    instruction: 'foco na investigação da casa',
    notes: 'NOTAS_DE_ENTRADA',
  });
  for (const heading of required) {
    assert(finalPrompt.includes(heading), `final prompt missing ${heading}`);
  }
  assert(finalPrompt.includes('NOTAS_DE_ENTRADA'), 'final prompt dropped the internal notes');
  assert(finalPrompt.includes('foco na investigação da casa'), 'final prompt dropped the instruction');
  assert(finalPrompt.includes('Kasane, Mello'), 'final prompt dropped the roster');

  const finalSystem = buildFinalSystemPrompt('pt-BR');
  assert(
    finalSystem.includes('insumo') && finalSystem.includes('não texto final'),
    'final system prompt must mark notes as internal input',
  );
  assert(
    finalSystem.includes('Pontos incertos') && finalSystem.includes('OBRIGATÓRIA'),
    'final system prompt must make uncertain points mandatory',
  );

  const mapSystem = buildMapSystemPrompt('pt-BR');
  assert(mapSystem.includes('NOTAS INTERNAS'), 'map prompt must request internal notes');
  assert(
    mapSystem.includes('fato') && mapSystem.includes('alegação'),
    'map prompt must separate fact from allegation',
  );

  console.log('✅ recap prompt: exact schema and mandatory sections');
}

async function testOpenAiAdapter(): Promise<void> {
  const calls: Array<{ url: string; init?: { headers?: Record<string, string>; body?: string } }> = [];
  const fakeFetch = async (
    url: string,
    init?: { headers?: Record<string, string>; body?: string },
  ): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '  ata pronta  ' }, finish_reason: 'stop' }],
      }),
    };
  };

  const provider = createOpenAiCompatibleProvider({
    baseUrl: 'http://localhost:11434/v1/',
    model: 'qwen2.5:14b',
    timeoutMs: 5000,
    fetchImpl: fakeFetch,
    backoffMs: 1,
    sleep: async () => undefined,
  });

  const result = await provider.complete({
    system: 'sistema',
    prompt: 'prompt',
    maxTokens: 1234,
  });

  assert(result.text === 'ata pronta', 'content was not trimmed into the result');
  assert(result.truncated === false, 'stop finish_reason must not be truncated');
  assert(calls.length === 1, 'successful call must not retry');
  assert(calls[0].url === 'http://localhost:11434/v1/chat/completions', `wrong URL: ${calls[0].url}`);

  const headers = calls[0].init?.headers ?? {};
  assert(!('Authorization' in headers), 'local provider must not send an Authorization header');

  const body = JSON.parse(String(calls[0].init?.body)) as {
    model: string;
    max_tokens: number;
    messages: Array<{ role: string; content: string }>;
  };
  assert(body.model === 'qwen2.5:14b', 'model not forwarded');
  assert(body.max_tokens === 1234, 'max_tokens not forwarded');
  assert(body.messages[0].role === 'system', 'system message missing');
  assert(body.messages[1].content === 'prompt', 'user prompt missing');

  // Hosted provider: Bearer header only when a key exists.
  await createOpenAiCompatibleProvider({
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.1-8b-instant',
    apiKey: 'test-key-not-real',
    timeoutMs: 5000,
    fetchImpl: fakeFetch,
    sleep: async () => undefined,
  }).complete({ system: 's', prompt: 'p', maxTokens: 10 });

  const hostedHeaders = calls[1].init?.headers ?? {};
  assert(hostedHeaders.Authorization === 'Bearer test-key-not-real', 'Bearer header missing');

  // finish_reason=length maps to truncated.
  const truncatedProvider = createOpenAiCompatibleProvider({
    baseUrl: 'http://localhost:1234/v1',
    model: 'm',
    timeoutMs: 5000,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'cortado' }, finish_reason: 'length' }],
      }),
    }),
  });
  const truncated = await truncatedProvider.complete({ system: 's', prompt: 'p', maxTokens: 10 });
  assert(truncated.truncated === true, 'length finish_reason must set truncated');

  // 401 is not retried; 500 is retried and then succeeds.
  let unauthorizedCalls = 0;
  const unauthorized = createOpenAiCompatibleProvider({
    baseUrl: 'http://x/v1',
    model: 'm',
    timeoutMs: 5000,
    fetchImpl: async () => {
      unauthorizedCalls += 1;
      return { ok: false, status: 401, json: async () => ({ error: { message: 'nope' } }) };
    },
    sleep: async () => undefined,
  });
  let unauthorizedError: unknown = null;
  try {
    await unauthorized.complete({ system: 's', prompt: 'p', maxTokens: 10 });
  } catch (error) {
    unauthorizedError = error;
  }
  assert(unauthorizedError instanceof RecapProviderHttpError, '401 must throw an HTTP error');
  assert(unauthorizedCalls === 1, '401 must not be retried');

  let attempts = 0;
  const backoffs: number[] = [];
  const flaky = createOpenAiCompatibleProvider({
    baseUrl: 'http://x/v1',
    model: 'm',
    timeoutMs: 5000,
    maxAttempts: 3,
    backoffMs: 10,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) {
        return { ok: false, status: 503, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
      };
    },
    sleep: async (ms) => {
      backoffs.push(ms);
    },
  });
  const recovered = await flaky.complete({ system: 's', prompt: 'p', maxTokens: 10 });
  assert(recovered.text === 'ok', 'retry after 503 failed');
  assert(attempts === 2, `expected 2 attempts, got ${attempts}`);
  assert(backoffs.length === 1 && backoffs[0] === 10, 'exponential backoff not applied');

  // Provider selection parsing.
  assert(parseRecapProvider('off') === 'off', 'off not parsed');
  assert(parseRecapProvider('RELAY') === 'relay', 'relay not parsed');
  assert(parseRecapProvider('openai') === 'openai', 'openai not parsed');
  assert(parseRecapProvider('openai-compatible') === 'openai', 'alias not parsed');
  assert(parseRecapProvider('') === 'off', 'empty provider must be off');

  let rejected = false;
  try {
    parseRecapProvider('nonsense');
  } catch {
    rejected = true;
  }
  assert(rejected, 'unknown provider must be rejected, not silently disabled');

  console.log('✅ recap provider: openai-compatible request, auth, retry and truncation');
}

class FakeRecapProvider implements RecapProvider {
  readonly kind = 'openai' as const;
  mapCalls = 0;
  reduceCalls = 0;
  finalCalls = 0;

  constructor(private readonly notes: string) {}

  async complete(request: RecapCompletionRequest): Promise<RecapCompletion> {
    if (request.system.includes('Produza notas estruturadas')) {
      this.mapCalls += 1;
      return { text: this.notes, truncated: false };
    }
    if (request.system.includes('consolida notas internas')) {
      this.reduceCalls += 1;
      return { text: this.notes, truncated: false };
    }

    this.finalCalls += 1;

    // The final pass is one call per section; answer with a valid body for the
    // section named in the prompt.
    const heading = (request.prompt.match(/seção "(## [^"]+)"/) || [])[1] || '';
    const bodies: Record<string, string> = {
      '## Resumo geral': 'O grupo investigou a casa e encontrou a carta.',
      '## Acontecimentos da sessão': [
        '### 1. A porta',
        'Encontraram uma porta trancada.',
        '### 2. O porão',
        'Desceram ao porão com uma vela.',
        '### 3. A carta',
        'Acharam a carta de despejo sobre a mesa.',
      ].join('\n'),
      '## NPCs e informações importantes': '### Vera\nFato: cuida das crianças.',
      '## Destaques dos personagens': '### Kasane\nAbriu a porta e leu a carta.',
      '## Situação ao final da sessão': 'Dentro da casa, com a carta em mãos.',
      '## Pontos incertos': '- Nomes ambíguos no ASR.',
      '## Nota sobre a transcrição':
        'Texto veio de ASR; nomes podem estar grafados foneticamente.',
    };

    return { text: bodies[heading] ?? 'Nada identificado.', truncated: false };
  }
}

async function testMapReduce(): Promise<void> {
  const lines = Array.from({ length: 90 }, (_, index) =>
    `[Kasane] Linha ${index} com bastante texto para forçar mais de um bloco de mapa na sessão.`,
  );
  const srt = srtFor(lines);

  const provider = new FakeRecapProvider('## Eventos\n- Algo aconteceu no bloco.');
  const result = await RecapService.generate(
    { campaign: 'Campanha Teste', srt, participants: ['Kasane'] },
    { provider, maxChars: 2000 },
  );

  assert(result.chunks > 1, `expected multiple map chunks, got ${result.chunks}`);
  assert(provider.mapCalls === result.chunks, `one map call per chunk expected (${provider.mapCalls}/${result.chunks})`);
  assert(provider.finalCalls === RECAP_SECTIONS.length, `one call per section expected (${provider.finalCalls}/${RECAP_SECTIONS.length})`);
  assert(
    result.markdown.startsWith('# Campanha Teste - Resumo da sessão'),
    'recap must start with the required title',
  );
  assert(result.markdown.includes('## Pontos incertos'), 'mandatory section missing from output');

  // With a tiny per-note budget the merge phase must call the reducer.
  const longNotes = '## Eventos\n- ' + 'x'.repeat(700);
  const reducing = new FakeRecapProvider(longNotes);
  const reduced = await RecapService.generate(
    { campaign: 'Campanha Teste', srt, participants: ['Kasane'] },
    { provider: reducing, maxChars: 2000 },
  );
  assert(reducing.mapCalls > 1, 'expected multiple map calls for the reduce test');
  assert(reducing.reduceCalls > 0, 'reduce phase never ran');
  assert(reduced.reductions > 0, 'reduction count not reported');

  // A provider error must surface as a rejection, never as a partial file.
  const failing: RecapProvider = {
    kind: 'openai',
    async complete() {
      throw new Error('provider down');
    },
  };
  let failed = false;
  try {
    await RecapService.generate(
      { campaign: 'Campanha Teste', srt, participants: [] },
      { provider: failing, maxChars: 2000 },
    );
  } catch {
    failed = true;
  }
  assert(failed, 'provider failure must reject so the caller can warn');

  console.log('✅ recap service: map-reduce levels and provider failures');
}

function testFormatting(): void {
  const markdown = [
    '# Campanha Teste - Resumo da sessão',
    '## Resumo geral',
    'O grupo voltou à casa e encontrou o porão aberto.',
    '## Acontecimentos da sessão',
    '### 1. A chegada',
    'Texto.',
    '### 2. O porão',
    'Texto.',
    '## NPCs e informações importantes',
    'Nada identificado.',
  ].join('\n');

  const short = buildRecapShort(markdown);
  assert(short.includes('Campanha Teste'), 'short version lost the campaign title');
  assert(short.includes('porão aberto'), 'short version lost the summary');
  assert(short.includes('A chegada') && short.includes('O porão'), 'short version lost the scenes');
  assert(short.length <= 1500, `short version too long: ${short.length}`);

  const long = Array.from({ length: 80 }, () => 'palavra '.repeat(20)).join('\n\n');
  const chunks = chunkDiscordText(long);
  assert(chunks.length > 1, 'long recap must be chunked');
  for (const chunk of chunks) {
    assert(chunk.length <= 1900, `chunk over Discord limit: ${chunk.length}`);
  }
  assert(chunks.join('\n\n').replace(/\s+/g, ' ').includes('palavra'), 'chunks lost content');

  console.log('✅ recap formatting: short digest and Discord-sized chunks');
}

function testValidation(): void {
  const good = [
    '# Campanha - Resumo da sessão',
    '## Resumo geral',
    'O grupo investigou a casa e encontrou a carta.',
    '## Acontecimentos da sessão',
    '### 1. A chegada ao orfanato',
    'Mello voltou e encontrou Vera.',
    '### 2. O contrato',
    'O grupo leu o contrato em voz alta.',
    '### 3. A investigação',
    'Kasane achou a carta de despejo.',
    '## NPCs e informações importantes',
    '### Vera',
    'Fato: cuida das crianças. Suspeita: sabe mais do que diz.',
    '## Destaques dos personagens',
    '### Kasane',
    'Conduziu a investigação.',
    '## Situação ao final da sessão',
    'O grupo decidiu ficar.',
    '## Pontos incertos',
    'O nome do NPC foi ouvido como "Elise" e "Elisa".',
    '## Nota sobre a transcrição',
    'Texto veio de ASR; nomes podem estar grafados foneticamente.',
  ].join('\n');

  const ok = validateRecap(good);
  assert(ok.ok, `valid recap rejected: ${ok.problems.join('; ')}`);
  assert(ok.scenes === 3, `scene count wrong: ${ok.scenes}`);

  const looped = good.replace(
    '### 3. A investigação\nKasane achou a carta de despejo.',
    Array.from({ length: 40 }, (_, i) => `### ${i + 1}. Caio-Shiki diz que Goku está comendo.`).join('\n'),
  );
  const bad = validateRecap(looped);
  assert(!bad.ok, 'degenerate scene list must be rejected');
  assert(
    bad.problems.some((p) => p.includes('too many scenes') || p.includes('repetitive')),
    `expected a scene problem, got: ${bad.problems.join('; ')}`,
  );

  const missing = good.replace(
    '## Pontos incertos\nO nome do NPC foi ouvido como "Elise" e "Elisa".\n',
    '',
  );
  assert(!validateRecap(missing).ok, 'missing mandatory section must be rejected');

  const repeated = `${good}\n${Array.from(
    { length: 5 },
    () => 'Esta linha longa se repete sem parar no texto gerado.',
  ).join('\n')}`;
  assert(!validateRecap(repeated).ok, 'repeated long line must be rejected');

  const feedback = buildValidationFeedback(['too many scenes: 40 (max 20)']);
  assert(feedback.includes('too many scenes'), 'feedback must quote the problem');
  assert(feedback.includes('3 e 15'), 'feedback must restate the scene rule');

  // A model that echoes the section heading must not produce an empty section.
  const assembled = assembleRecap('Campanha', {
    overview: 'Resumo.',
    events: '### 1. A porta\nAbriram a porta.',
    npcs: '## NPCs e informações importantes\n### Vera\nFato: cuida das crianças.',
    characters: '### Kasane\nAbriu a porta.',
    state: 'Dentro da casa.',
    uncertain: '## Pontos incertos\n- Nomes ambíguos.',
    transcriptNote: '## Nota sobre a transcrição\nTexto veio de ASR.',
  });
  const echoed = validateRecap(assembled);
  assert(echoed.ok, `echoed headings broke the ata: ${echoed.problems.join('; ')}`);
  assert(
    assembled.split('## Pontos incertos').length === 2,
    'echoed heading duplicated the section title',
  );

  console.log('✅ recap validation: structure, scene cap and loop detection');
}

async function main(): Promise<void> {
  await testChunking();
  testPrompts();
  await testOpenAiAdapter();
  await testMapReduce();
  testFormatting();
  testValidation();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
