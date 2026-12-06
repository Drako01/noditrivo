import { NO_CACHE, type AnalysisCache } from './cache';
import type { DocumentChange } from './evidence';
import { getChangedFiles, readFileAtBaseline } from './git';
import { analyzeImpact, isAnalyzableDocument, type ChangedFile, type ImpactReport } from './impact';
import type { MessageKey, MessageParams } from '../i18n';

/** Hard bounds that keep the analysis predictable on large repositories. */
export const LIMITS = {
  maxSourceFiles: 3000,
  maxFileBytes: 1024 * 1024,
  maxChangedFiles: 5000,
  readBatchSize: 50,
} as const;

export type ReadResult = { readonly kind: 'ok'; readonly text: string } | { readonly kind: 'large' } | { readonly kind: 'unreadable' };

/** An expected failure whose message is localized by the UI layer. */
export class AnalysisError extends Error {
  constructor(readonly key: MessageKey, readonly params: MessageParams = {}) {
    super(key);
    this.name = 'AnalysisError';
  }
}

/** How the analysis sees the project: the editor (with unsaved buffers) or the plain file system (MCP server). */
export interface ProjectReader {
  /** Root-relative paths of files that are open with unsaved changes. */
  unsavedPaths(): readonly string[];
  /** Root-relative JavaScript and TypeScript sources, at most `limit` entries. */
  listSources(limit: number): Promise<readonly string[]>;
  /** Current text of a project file, bounded by `LIMITS.maxFileBytes`. */
  readCurrent(rel: string): Promise<ReadResult>;
  /** Throws the reader's own cancellation error when the run was cancelled. */
  throwIfCancelled(): void;
}

/** Changed files against the baseline, the project sources and the changed documents, analyzed into one impact report. */
export async function analyzeProject(rootPath: string, baseline: string, reader: ProjectReader, signal: AbortSignal, cache: AnalysisCache = NO_CACHE): Promise<ImpactReport> {
  const tracked = await getChangedFiles(rootPath, baseline, signal);
  const unsaved = reader.unsavedPaths();
  const known = new Set(tracked.map(file => file.path));
  const changed: ChangedFile[] = [
    ...tracked,
    ...unsaved.filter(rel => !known.has(rel)).map(rel => ({ path: rel, status: 'unsaved' as const })),
  ];
  if (changed.length > LIMITS.maxChangedFiles) {
    throw new AnalysisError('error.tooManyChanges', { count: changed.length, max: LIMITS.maxChangedFiles });
  }

  const found = await reader.listSources(LIMITS.maxSourceFiles + 1);
  const truncated = found.length > LIMITS.maxSourceFiles;
  const files = found.slice(0, LIMITS.maxSourceFiles);

  const sources = new Map<string, string>();
  let skippedLarge = 0;
  let skippedUnreadable = 0;
  const count = (result: ReadResult): void => {
    if (result.kind === 'large') skippedLarge++;
    else if (result.kind === 'unreadable') skippedUnreadable++;
  };

  const readSource = async (rel: string): Promise<void> => {
    const result = await reader.readCurrent(rel);
    if (result.kind === 'ok') sources.set(rel, result.text);
    else count(result);
  };

  const readDocument = async (file: ChangedFile): Promise<DocumentChange | undefined> => {
    const hadBaseline = file.status !== 'added' && file.status !== 'untracked' && file.status !== 'copied';
    const before = hadBaseline ? await readFileAtBaseline(rootPath, baseline, file.oldPath ?? file.path, signal) : undefined;
    if (before !== undefined && before.length > LIMITS.maxFileBytes) {
      skippedLarge++;
      return undefined;
    }
    if (file.status === 'deleted') return { path: file.path, status: file.status, before };
    const current = await reader.readCurrent(file.path);
    if (current.kind !== 'ok') {
      count(current);
      return undefined;
    }
    return { path: file.path, status: file.status, before, after: current.text };
  };

  const inBatches = async <T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> => {
    for (let i = 0; i < items.length; i += LIMITS.readBatchSize) {
      reader.throwIfCancelled();
      await Promise.all(items.slice(i, i + LIMITS.readBatchSize).map(work));
    }
  };

  await inBatches(files, readSource);

  const documents: DocumentChange[] = [];
  await inBatches(changed.filter(file => isAnalyzableDocument(file.path)), async file => {
    const document = await readDocument(file);
    if (document) documents.push(document);
  });

  return analyzeImpact(baseline, changed, sources, { scannedFiles: sources.size, skippedLarge, skippedUnreadable, truncated }, documents, cache);
}
