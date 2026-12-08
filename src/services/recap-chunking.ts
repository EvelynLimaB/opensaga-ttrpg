/**
 * Pure splitting helpers for campaign recaps.
 *
 * A 3h session does not fit in one model context, so the SRT is split into
 * chunks that NEVER cut a subtitle block (an utterance) in half. Chunks carry a
 * small overlap of cues so a scene that starts at a boundary is not lost.
 */

export interface SrtCue {
  index: number;
  start: string;
  end: string;
  text: string;
}

/**
 * Parse an SRT document into cues. Tolerant of CRLF, a BOM and blocks that
 * omit the numeric index line (some ASR exports do): a block without a timing
 * line is appended to the previous cue instead of being dropped.
 */
export function parseSrt(srt: string): SrtCue[] {
  const normalized = (srt || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
  if (!normalized) return [];

  const cues: SrtCue[] = [];

  for (const block of normalized.split(/\n{2,}/)) {
    const lines = block
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) continue;

    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex === -1) {
      const previous = cues[cues.length - 1];
      if (previous) previous.text += `\n${lines.join('\n')}`;
      continue;
    }

    const [start = '', end = ''] = lines[timingIndex]
      .split('-->')
      .map((part) => part.trim());
    const text = lines.slice(timingIndex + 1).join('\n').trim();
    if (!text) continue;

    const indexLine = timingIndex > 0 ? lines[timingIndex - 1] : '';
    const index = /^\d+$/.test(indexLine)
      ? Number.parseInt(indexLine, 10)
      : cues.length + 1;

    cues.push({ index, start, end, text });
  }

  return cues;
}

/** One labelled line: `[00:00:12,340] Kasane: ...`. */
export function formatCue(cue: SrtCue): string {
  return `[${cue.start}] ${cue.text}`;
}

export function renderCues(cues: SrtCue[]): string {
  return cues.map(formatCue).join('\n');
}

/**
 * Split cues into chunks of at most `maxChars` characters, breaking only
 * between cues. Consecutive chunks share `overlapCues` cues so an utterance
 * that starts a chunk is not missing context. A single cue longer than
 * `maxChars` stays alone in its chunk: truncating it would lose speech.
 */
export function chunkCues(
  cues: SrtCue[],
  maxChars: number,
  overlapCues = 2,
): SrtCue[][] {
  if (cues.length === 0) return [];

  const limit = Math.max(1, Math.floor(maxChars));
  const overlap = Math.max(0, Math.floor(overlapCues));
  const chunks: SrtCue[][] = [];

  let current: SrtCue[] = [];
  let size = 0;

  const lengthOf = (cue: SrtCue): number => formatCue(cue).length + 1;

  for (const cue of cues) {
    const cueLength = lengthOf(cue);

    if (current.length > 0 && size + cueLength > limit) {
      chunks.push(current);
      current = overlap > 0 ? current.slice(-overlap) : [];
      size = current.reduce((total, entry) => total + lengthOf(entry), 0);
    }

    current.push(cue);
    size += cueLength;
  }

  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Group consecutive text fragments (map notes) into batches whose joined size
 * stays under `maxChars`. A fragment larger than the limit is kept alone.
 */
export function groupTextFragments(
  fragments: string[],
  maxChars: number,
): string[][] {
  const limit = Math.max(1, Math.floor(maxChars));
  const groups: string[][] = [];
  let current: string[] = [];
  let size = 0;

  for (const fragment of fragments) {
    const fragmentSize = fragment.length + 2; // blank line separator
    if (current.length > 0 && size + fragmentSize > limit) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(fragment);
    size += fragmentSize;
  }

  if (current.length > 0) groups.push(current);
  return groups;
}
