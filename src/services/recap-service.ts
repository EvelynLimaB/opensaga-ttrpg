import { Config } from '../config';
import { chunkCues, groupTextFragments, parseSrt, renderCues } from './recap-chunking';
import {
  buildFinalSystemPrompt,
  buildFinalUserPrompt,
  buildMapSystemPrompt,
  buildMapUserPrompt,
  buildReduceSystemPrompt,
  buildReduceUserPrompt,
} from './recap-prompt';
import {
  createRecapProvider,
  RecapProvider,
} from './recap-provider';
import { buildValidationFeedback, validateRecap } from './recap-validate';

/**
 * Map-reduce campaign recap.
 *
 * map    — chunk the labelled SRT on cue boundaries and turn each chunk into
 *          internal notes (events, NPCs, quotes, uncertainties).
 * reduce — merge notes until they fit, then write the final ata with the exact
 *          section contract. Pure helpers live in recap-chunking/recap-prompt
 *          so chunking and prompts are testable without a model.
 */

const MAP_MAX_TOKENS = 1500;
const REDUCE_MAX_TOKENS = 1500;
const FINAL_MAX_TOKENS = 4000;
const MAP_OVERLAP_CUES = 2;
const MIN_CHUNK_CHARS = 2000;

export interface RecapRequest {
  campaign: string;
  srt: string;
  participants: string[];
  /** Optional GM focus, e.g. "foco na investigação da casa". */
  instruction?: string;
}

export interface RecapResult {
  markdown: string;
  /** Subtitle chunks sent to the map phase. */
  chunks: number;
  /** Intermediate merge calls in the reduce phase. */
  reductions: number;
  truncated: boolean;
}

export interface RecapGenerateOptions {
  provider?: RecapProvider | null;
  maxChars?: number;
}

function finalMarkdown(raw: string, campaign: string): string {
  let text = raw.trim();

  // Some models wrap the answer in a fenced block despite instructions.
  const fence = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/);
  if (fence) text = fence[1].trim();

  if (!text.startsWith('#')) {
    text = `# ${campaign} - Resumo da sessão\n\n${text}`;
  }

  return `${text}\n`;
}

export class RecapService {
  static isConfigured(): boolean {
    return createRecapProvider() !== null;
  }

  static async generate(
    request: RecapRequest,
    options: RecapGenerateOptions = {},
  ): Promise<RecapResult> {
    const provider =
      options.provider !== undefined ? options.provider : createRecapProvider();
    if (!provider) {
      throw new Error(
        'Recap generation is disabled (RECAP_PROVIDER=off) or the selected provider is not configured',
      );
    }

    const campaign = request.campaign.trim() || 'Campanha';
    const language = Config.RECAP_LANGUAGE || 'pt-BR';
    const maxChars = Math.max(
      MIN_CHUNK_CHARS,
      options.maxChars ?? Config.RECAP_MAX_CHARS,
    );

    const cues = parseSrt(request.srt);
    if (cues.length === 0) {
      throw new Error('Transcript has no usable SRT cues');
    }

    const chunks = chunkCues(cues, maxChars, MAP_OVERLAP_CUES);
    const mapSystem = buildMapSystemPrompt(language);

    let truncated = false;
    const notes: string[] = [];

    for (let index = 0; index < chunks.length; index++) {
      const result = await provider.complete({
        system: mapSystem,
        prompt: buildMapUserPrompt({
          campaign,
          language,
          index: index + 1,
          total: chunks.length,
          transcript: renderCues(chunks[index]),
        }),
        maxTokens: MAP_MAX_TOKENS,
      });
      truncated = truncated || result.truncated;

      const text = result.text.trim();
      if (text) notes.push(text);
    }

    if (notes.length === 0) {
      throw new Error('Recap provider returned no notes from the transcript');
    }

    const reduceSystem = buildReduceSystemPrompt(language);
    let reductions = 0;
    let level = notes;

    while (level.length > 1 && level.join('\n\n').length > maxChars) {
      const groups = groupTextFragments(level, maxChars);
      if (groups.length === level.length) break; // notes cannot shrink further

      const merged: string[] = [];
      for (const group of groups) {
        if (group.length === 1) {
          merged.push(group[0]);
          continue;
        }

        const result = await provider.complete({
          system: reduceSystem,
          prompt: buildReduceUserPrompt({
            campaign,
            language,
            notes: group.join('\n\n---\n\n'),
          }),
          maxTokens: REDUCE_MAX_TOKENS,
        });
        truncated = truncated || result.truncated;
        reductions += 1;
        merged.push(result.text.trim() || group.join('\n\n'));
      }

      level = merged;
    }

    const finalSystem = buildFinalSystemPrompt(language);
    const basePrompt = buildFinalUserPrompt({
      campaign,
      language,
      participants: request.participants,
      instruction: request.instruction,
      notes: level.join('\n\n---\n\n'),
    });

    // Small local models degenerate (one scene per utterance, or a repeated
    // sentence). Validate the structure and retry once with the problems named.
    let lastProblems: string[] = [];

    for (let attempt = 1; attempt <= 2; attempt++) {
      const prompt =
        attempt === 1 ? basePrompt : `${basePrompt}\n\n${buildValidationFeedback(lastProblems)}`;

      const final = await provider.complete({
        system: finalSystem,
        prompt,
        maxTokens: FINAL_MAX_TOKENS,
      });
      truncated = truncated || final.truncated;

      if (!final.text.trim()) {
        lastProblems = ['empty answer'];
        continue;
      }

      const markdown = finalMarkdown(final.text, campaign);
      const validation = validateRecap(markdown);

      if (validation.ok) {
        return {
          markdown,
          chunks: chunks.length,
          reductions,
          truncated,
        };
      }

      lastProblems = validation.problems;
      console.warn(
        `[RecapService] attempt ${attempt} rejected: ${validation.problems.join('; ')}`,
      );
    }

    throw new Error(`Recap output failed validation: ${lastProblems.join('; ')}`);
  }
}
