import fs from 'fs';
import path from 'path';

/**
 * Finds the most recent recorded session that has a labelled SRT, for `/recap`.
 *
 * Sessions are directories under RECORDINGS_DIR; discovery does not depend on
 * the directory naming scheme, only on `transcript.srt` + `metadata.json`.
 */

export interface RecapSessionInfo {
  dir: string;
  srtPath: string;
  campaign: string;
  participants: string[];
}

interface SessionMetadata {
  guildId?: unknown;
  callName?: unknown;
  speakers?: unknown;
  characterTimeline?: unknown;
  stoppedAt?: unknown;
}

function readMetadata(dir: string): SessionMetadata | null {
  const metadataPath = path.join(dir, 'metadata.json');
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as SessionMetadata;
  } catch {
    return null;
  }
}

function collectLabels(metadata: SessionMetadata): string[] {
  const labels: string[] = [];

  if (metadata.speakers && typeof metadata.speakers === 'object') {
    for (const value of Object.values(metadata.speakers as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) labels.push(value.trim());
    }
  }

  if (metadata.characterTimeline && typeof metadata.characterTimeline === 'object') {
    for (const entries of Object.values(metadata.characterTimeline as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const label = (entry as { label?: unknown }).label;
        if (typeof label === 'string' && label.trim()) labels.push(label.trim());
      }
    }
  }

  return Array.from(new Set(labels));
}

function campaignName(metadata: SessionMetadata, dir: string): string {
  if (typeof metadata.callName === 'string' && metadata.callName.trim()) {
    return metadata.callName.trim();
  }
  const base = path.basename(dir);
  return base.replace(/[-_]\d{4}-\d{2}-\d{2}.*$/, '').trim() || base;
}

/** Load a session directory, or null when it has no transcript/metadata. */
export function loadRecapSession(dir: string, expectedGuildId?: string): RecapSessionInfo | null {
  const srtPath = path.join(dir, 'transcript.srt');
  if (!fs.existsSync(srtPath)) return null;

  const metadata = readMetadata(dir);
  if (!metadata) return null;
  if (expectedGuildId && metadata.guildId !== expectedGuildId) return null;

  return {
    dir,
    srtPath,
    campaign: campaignName(metadata, dir),
    participants: collectLabels(metadata),
  };
}

/** Recursively collect directories that contain `transcript.srt` (bounded depth). */
function collectSessionDirs(root: string, maxDepth: number): string[] {
  const found: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];

  while (stack.length > 0) {
    const { dir, depth } = stack.pop() as { dir: string; depth: number };

    if (fs.existsSync(path.join(dir, 'transcript.srt'))) {
      found.push(dir);
    }
    if (depth >= maxDepth) continue;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      stack.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }

  return found;
}

/**
 * Most recent session of `guildId` with a transcript. When `guildId` is
 * omitted, all sessions are considered (used by tests and local tooling).
 */
export function findLatestRecapSession(
  recordingsDir: string,
  guildId?: string,
): RecapSessionInfo | null {
  if (!recordingsDir || !fs.existsSync(recordingsDir)) return null;

  let newest: { session: RecapSessionInfo; mtimeMs: number } | null = null;

  for (const dir of collectSessionDirs(recordingsDir, 3)) {
    const session = loadRecapSession(dir, guildId);
    if (!session) continue;

    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(session.srtPath).mtimeMs;
    } catch {
      continue;
    }

    if (!newest || mtimeMs > newest.mtimeMs) {
      newest = { session, mtimeMs };
    }
  }

  return newest?.session ?? null;
}
