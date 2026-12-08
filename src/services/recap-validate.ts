/**
 * Structural validation for the generated recap.
 *
 * Small local models degenerate: they enumerate one "scene" per utterance, or
 * latch onto a single sentence and repeat it until the token limit. The bot
 * posts the model output verbatim, so a degenerate answer must be caught here
 * and retried, never published.
 *
 * Pure functions only — no I/O, no model calls.
 */

export interface RecapValidationOptions {
  /** Upper bound for numbered scenes in "Acontecimentos da sessão". */
  maxScenes?: number;
  /** Minimum share of distinct scene titles (0..1). */
  minDistinctSceneRatio?: number;
  /** A single long line repeated more than this is treated as a loop. */
  maxLineRepeats?: number;
}

export interface RecapValidation {
  ok: boolean;
  problems: string[];
  scenes: number;
  distinctScenes: number;
}

const REQUIRED_HEADINGS = [
  '## Resumo geral',
  '## Acontecimentos da sessão',
  '## NPCs e informações importantes',
  '## Destaques dos personagens',
  '## Situação ao final da sessão',
  '## Pontos incertos',
  '## Nota sobre a transcrição',
];

const SCENE_RE = /^###\s+\d+\.\s+(.+?)\s*$/;

function sectionBody(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  if (start < 0) return '';
  const rest = markdown.slice(start + heading.length);
  const next = rest.search(/^##\s/m);
  const body = next >= 0 ? rest.slice(0, next) : rest;
  return body.replace(/^#+\s.*$/gm, '').trim();
}

function countLineRepeats(markdown: string): { line: string; count: number } | null {
  const counts = new Map<string, number>();
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    if (line.length < 24) continue;
    if (line.startsWith('#') || line.startsWith('-') || line.startsWith('|')) continue;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  let worst: { line: string; count: number } | null = null;
  for (const [line, count] of counts) {
    if (!worst || count > worst.count) worst = { line, count };
  }
  return worst;
}

export function validateRecap(
  markdown: string,
  options: RecapValidationOptions = {},
): RecapValidation {
  const maxScenes = options.maxScenes ?? 20;
  const minDistinctSceneRatio = options.minDistinctSceneRatio ?? 0.6;
  const maxLineRepeats = options.maxLineRepeats ?? 3;
  const problems: string[] = [];

  const text = markdown.trim();
  if (!text.startsWith('# ')) {
    problems.push('missing top-level title');
  }

  let cursor = -1;
  for (const heading of REQUIRED_HEADINGS) {
    const index = text.indexOf(heading);
    if (index < 0) {
      problems.push(`missing section: ${heading}`);
      continue;
    }
    if (index < cursor) {
      problems.push(`section out of order: ${heading}`);
    }
    cursor = index;
  }

  const sceneTitles: string[] = [];
  for (const line of text.split('\n')) {
    const match = line.match(SCENE_RE);
    if (match) sceneTitles.push(match[1].toLowerCase());
  }

  const distinctScenes = new Set(sceneTitles).size;
  if (sceneTitles.length === 0) {
    problems.push('no numbered scenes under "Acontecimentos da sessão"');
  } else if (sceneTitles.length > maxScenes) {
    problems.push(`too many scenes: ${sceneTitles.length} (max ${maxScenes})`);
  } else if (distinctScenes / sceneTitles.length < minDistinctSceneRatio) {
    problems.push(
      `scenes are repetitive: ${distinctScenes} distinct of ${sceneTitles.length}`,
    );
  }

  for (const heading of ['## Pontos incertos', '## Nota sobre a transcrição']) {
    if (!sectionBody(text, heading)) {
      problems.push(`empty section: ${heading}`);
    }
  }

  const repeated = countLineRepeats(text);
  if (repeated && repeated.count > maxLineRepeats) {
    problems.push(
      `repeated line ${repeated.count}x: "${repeated.line.slice(0, 60)}"`,
    );
  }

  return {
    ok: problems.length === 0,
    problems,
    scenes: sceneTitles.length,
    distinctScenes,
  };
}

/** Section-level check used before assembling the final ata. */
export function validateSection(
  id: string,
  body: string,
): { ok: boolean; problems: string[] } {
  const text = body.trim();
  if (!text) return { ok: false, problems: ['empty section'] };

  if (id !== 'events') {
    return text.length < 10
      ? { ok: false, problems: ['section too short'] }
      : { ok: true, problems: [] };
  }

  const titles = text
    .split('\n')
    .map((line) => line.match(SCENE_RE))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map((match) => match[1].toLowerCase());

  const problems: string[] = [];
  if (titles.length === 0) problems.push('no numbered scenes');
  if (titles.length > 15) problems.push(`too many scenes: ${titles.length} (max 15)`);
  if (titles.length > 1) {
    const distinct = new Set(titles).size;
    if (distinct / titles.length < 0.6) {
      problems.push(`scenes are repetitive: ${distinct} distinct of ${titles.length}`);
    }
  }

  return { ok: problems.length === 0, problems };
}

/** Correction appended to the retry prompt when the first answer was invalid. */
export function buildValidationFeedback(problems: string[]): string {
  return [
    'Sua resposta anterior foi rejeitada pelo validador estrutural.',
    'Problemas encontrados:',
    ...problems.map((problem) => `- ${problem}`),
    '',
    'Reescreva a ata inteira corrigindo esses pontos. Em "Acontecimentos da sessão",',
    'agrupe falas do mesmo assunto em UMA cena: use entre 3 e 15 cenas, nunca uma',
    'cena por fala, e não repita a mesma cena ou a mesma frase.',
  ].join('\n');
}
