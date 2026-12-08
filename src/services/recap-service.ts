import { Config } from '../config';
import { chunkCues, groupTextFragments, parseSrt, renderCues } from './recap-chunking';
import {
  assembleRecap,
  buildMapSystemPrompt,
  buildMapUserPrompt,
  buildReduceSystemPrompt,
  buildReduceUserPrompt,
  buildSectionSystemPrompt,
  buildSectionUserPrompt,
  RECAP_SECTIONS,
  RecapSectionId,
} from './recap-prompt';
import {
  createRecapProvider,
  RecapProvider,
} from './recap-provider';
import { buildValidationFeedback, validateRecap, validateSection } from './recap-validate';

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

/**
 * Clean a section body: models often wrap it in a fence or echo the section
 * heading. A echoed `##` heading would make the assembled ata look like an
 * empty section, so strip it here.
 */
function normalizeSectionBody(raw: string): string {
  let body = raw.trim();
  const fence = body.match(/^```[a-z]*\s*\n([\s\S]*?)\n```$/i);
  if (fence) body = fence[1].trim();
  body = body.replace(/^##\s+[^\n]*\n+/, '').trim();
  return body;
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

    // One call per section. A single "write the whole ata" call collapses on
    // small local models: they drop a heading or enumerate one scene per line.
    const notesText = level.join('\n\n---\n\n');
    const parts = {} as Record<RecapSectionId, string>;

    for (const section of RECAP_SECTIONS) {
      const system = buildSectionSystemPrompt(section.id, language);
      const basePrompt = buildSectionUserPrompt(section.id, {
        campaign,
        language,
        participants: request.participants,
        instruction: request.instruction,
        notes: notesText,
      });

      let body = '';
      let problems: string[] = [];

      for (let attempt = 1; attempt <= 2; attempt++) {
        const prompt =
          attempt === 1 ? basePrompt : `${basePrompt}\n\n${buildValidationFeedback(problems)}`;

        const result = await provider.complete({
          system,
          prompt,
          maxTokens: section.maxTokens,
        });
        truncated = truncated || result.truncated;

        body = normalizeSectionBody(result.text);

        const check = validateSection(section.id, body);
        if (check.ok) break;

        problems = check.problems;
        console.warn(
          `[RecapService] section ${section.id} attempt ${attempt} rejected: ${problems.join('; ')}`,
        );
        if (attempt === 2) body = '';
      }

      parts[section.id] = body;
    }

    const markdown = assembleRecap(campaign, parts);
    const validation = validateRecap(markdown);

    if (!validation.ok) {
      throw new Error(`Recap output failed validation: ${validation.problems.join('; ')}`);
    }

    return {
      markdown,
      chunks: chunks.length,
      reductions,
      truncated,
    };
  }
}
