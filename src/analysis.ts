import * as vscode from 'vscode';
import * as path from 'node:path';
import { NO_CACHE, type AnalysisCache } from './core/cache';
import type { ImpactReport } from './core/impact';
import { analyzeProject, LIMITS, type ProjectReader, type ReadResult } from './core/pipeline';

export { AnalysisError, LIMITS } from './core/pipeline';

const SOURCE_GLOB = '**/*.{js,jsx,ts,tsx,mjs,cjs}';
const EXCLUDE_GLOB = '**/{node_modules,dist,build,.next,coverage}/**';

export function isCancelled(error: unknown): boolean {
  return error instanceof vscode.CancellationError || (error instanceof Error && error.name === 'AbortError');
}

/** Path relative to the workspace folder, or undefined when outside its boundary. */
function toRootRelative(root: vscode.WorkspaceFolder, fsPath: string): string | undefined {
  const rel = path.relative(root.uri.fsPath, fsPath);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return undefined;
  return rel.replace(/\\/g, '/');
}

function collectUnsaved(root: vscode.WorkspaceFolder): Map<string, vscode.TextDocument> {
  const unsaved = new Map<string, vscode.TextDocument>();
  for (const doc of vscode.workspace.textDocuments) {
    if (!doc.isDirty || doc.uri.scheme !== 'file') continue;
    const rel = toRootRelative(root, doc.uri.fsPath);
    if (rel) unsaved.set(rel, doc);
  }
  return unsaved;
}

/** The editor's view of the project: unsaved buffers win over the files on disk. */
function editorReader(root: vscode.WorkspaceFolder, token: vscode.CancellationToken): ProjectReader {
  const unsaved = collectUnsaved(root);
  const decoder = new TextDecoder('utf-8');
  return {
    unsavedPaths: () => [...unsaved.keys()],
    listSources: async limit => {
      const found = await vscode.workspace.findFiles(new vscode.RelativePattern(root, SOURCE_GLOB), EXCLUDE_GLOB, limit, token);
      return found.map(uri => toRootRelative(root, uri.fsPath)).filter((rel): rel is string => rel !== undefined);
    },
    readCurrent: async (rel: string): Promise<ReadResult> => {
      const buffer = unsaved.get(rel);
      if (buffer) {
        const text = buffer.getText();
        return text.length > LIMITS.maxFileBytes ? { kind: 'large' } : { kind: 'ok', text };
      }
      try {
        const uri = vscode.Uri.joinPath(root.uri, rel);
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.size > LIMITS.maxFileBytes) return { kind: 'large' };
        return { kind: 'ok', text: decoder.decode(await vscode.workspace.fs.readFile(uri)) };
      } catch {
        // Unreadable files cannot constitute verified evidence; they are counted and reported.
        return { kind: 'unreadable' };
      }
    },
    throwIfCancelled: () => { if (token.isCancellationRequested) throw new vscode.CancellationError(); },
  };
}

export async function runAnalysis(root: vscode.WorkspaceFolder, baseline: string, token: vscode.CancellationToken, cache: AnalysisCache = NO_CACHE): Promise<ImpactReport> {
  const abort = new AbortController();
  const subscription = token.onCancellationRequested(() => abort.abort());
  try {
    return await analyzeProject(root.uri.fsPath, baseline, editorReader(root, token), abort.signal, cache);
  } finally {
    subscription.dispose();
  }
}
