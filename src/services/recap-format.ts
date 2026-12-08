/**
 * Formatting helpers for posting a recap to Discord: a short digest plus
 * message-sized chunks (Discord's practical limit is 2000 chars per message;
 * we stay at 1900 to leave room for counters/suffixes).
 */

export const DISCORD_CHUNK_LIMIT = 1900;

/** Split text into chunks that each fit within `limit`, preferring paragraph then line breaks. */
export function chunkDiscordText(text: string, limit = DISCORD_CHUNK_LIMIT): string[] {
  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    const value = current.replace(/\n+$/, '');
    if (value.trim().length > 0) chunks.push(value);
    current = '';
  };

  for (const paragraph of text.split(/\n{2,}/)) {
    const block = `${paragraph}\n\n`;

    if (block.length > limit) {
      flush();
      for (const line of paragraph.split('\n')) {
        let rest = line;
        while (rest.length > limit) {
          flush();
          chunks.push(rest.slice(0, limit));
          rest = rest.slice(limit);
        }
        if (current.length + rest.length + 1 > limit) flush();
        current += `${rest}\n`;
      }
      continue;
    }

    if (current.length + block.length > limit) flush();
    current += block;
  }

  flush();
  return chunks;
}

interface Section {
  level: number;
  heading: string;
  lines: string[];
}

function splitSections(markdown: string): { title: string; sections: Section[] } {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let title = '';
  const sections: Section[] = [];
  let current: Section | null = null;

  for (const line of lines) {
    if (line.startsWith('# ') && !title) {
      title = line.slice(2).trim();
      continue;
    }

    const heading = line.match(/^(#{2,3})\s+(.*)$/);
    if (heading) {
      current = {
        level: heading[1].length,
        heading: heading[2].trim(),
        lines: [],
      };
      sections.push(current);
      continue;
    }

    if (current) current.lines.push(line);
  }

  return { title, sections };
}

function truncateAtBoundary(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. '));
  const boundary = lastBreak > limit * 0.5 ? lastBreak : limit;
  return `${cut.slice(0, boundary).trimEnd()}…`;
}

/**
 * Short version posted in Discord; the full ata is attached as `recap.md`.
 * Uses the summary paragraph plus the chronological scene list.
 */
export function buildRecapShort(markdown: string, limit = 1500): string {
  const { title, sections } = splitSections(markdown);

  const summary = sections
    .find((section) => section.heading === 'Resumo geral')
    ?.lines.join('\n')
    .trim();

  const sceneHeadingIndex = sections.findIndex(
    (section) => section.heading === 'Acontecimentos da sessão',
  );
  const scenes: string[] = [];
  if (sceneHeadingIndex !== -1) {
    for (const section of sections.slice(sceneHeadingIndex + 1)) {
      if (section.level === 2) break;
      if (section.level === 3) scenes.push(section.heading);
    }
  }

  const parts: string[] = [];
  if (title) parts.push(`📜 **${title}**`);
  if (summary) parts.push(summary);

  if (scenes.length > 0) {
    const shown = scenes.slice(0, 8);
    const more = scenes.length - shown.length;
    parts.push(
      ['**Cenas:**', ...shown.map((scene) => `- ${scene}`), ...(more > 0 ? [`- (+${more})`] : [])].join('\n'),
    );
  }

  if (parts.length === 0) {
    parts.push(markdown.trim());
  }

  parts.push('_Ata completa anexada em `recap.md`._');

  return truncateAtBoundary(parts.join('\n\n'), limit);
}
