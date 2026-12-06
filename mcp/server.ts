// MCP server of Noditrivo: the same change-impact analysis as the panel, offered as a tool to Lola (ArmotuSitio IDE) and any MCP client.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { defineServer, defineTool, serveStdio, ToolError, type ServerDefinition } from '@armotusitio/mcp-kit';
import manifest from '../package.json';
import { analyzeProject, AnalysisError, LIMITS, type ProjectReader, type ReadResult } from '../src/core/pipeline';

const SOURCE = /\.(?:js|jsx|ts|tsx|mjs|cjs)$/;
/** The panel's exclusions, plus hidden folders such as `.git`. */
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'build', '.next', 'coverage']);
const MAX_FINDINGS = 200;
const MAX_EVIDENCE = 100;

/** The plain file system view of the project: no editor, so no unsaved buffers. */
function fileReader(root: string, signal: AbortSignal): ProjectReader {
  return {
    unsavedPaths: () => [],
    listSources: async limit => {
      const found: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => [])) {
          if (found.length >= limit) return;
          const rel = dir ? `${dir}/${entry.name}` : entry.name;
          if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name) && !entry.name.startsWith('.')) await walk(rel);
          else if (entry.isFile() && SOURCE.test(entry.name)) found.push(rel);
        }
      };
      await walk('');
      return found;
    },
    readCurrent: async (rel: string): Promise<ReadResult> => {
      try {
        const file = path.join(root, rel);
        if ((await fs.stat(file)).size > LIMITS.maxFileBytes) return { kind: 'large' };
        return { kind: 'ok', text: await fs.readFile(file, 'utf8') };
      } catch {
        return { kind: 'unreadable' };
      }
    },
    throwIfCancelled: () => signal.throwIfAborted(),
  };
}

interface Input { baseline?: string; files?: string[] }

const server = defineServer({
  name: 'noditrivo',
  version: manifest.version,
  // Widened until @armotusitio/mcp-kit 0.1.2, which types tool outputs for TypeScript 6 (exactOptionalPropertyTypes).
  tools: [
    defineTool<Input, Record<string, unknown>>({
      name: 'noditrivo_analyze_change_impact',
      description: 'Analyzes the impact of the changes against a Git baseline: which files import the changed ones, and breaking API, database, Compose, Kubernetes or Terraform changes. Offline and read-only.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: {
          baseline: { type: 'string', minLength: 1, maxLength: 200, pattern: '^[^\\s-][^\\s]*$', description: 'Git revision to compare with (default HEAD: uncommitted changes).' },
          files: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 500 }, description: 'Only report the impact of these changed files (project-relative).' },
        },
      },
      timeoutMs: 5 * 60_000,
      run: async (input, context) => {
        let report;
        try {
          report = await analyzeProject(context.root, input.baseline ?? 'HEAD', fileReader(context.root, context.signal), context.signal);
        } catch (error) {
          if (error instanceof AnalysisError) throw new ToolError('EXT_NODITRIVO_TOO_MANY_CHANGES', `Too many changed files (${String(error.params.count)}); the limit is ${String(error.params.max)}.`);
          throw new ToolError('EXT_NODITRIVO_ANALYSIS_FAILED', error instanceof Error && /git|revision|baseline/i.test(error.message) ? 'The baseline could not be read from Git.' : 'The impact analysis could not run.');
        }
        const only = input.files ? new Set(input.files.map(file => file.replace(/\\/g, '/'))) : undefined;
        const findings = report.findings.filter(finding => !only || only.has(finding.changedFile));
        const evidence = report.evidence.filter(item => !only || only.has(item.file));
        const affected = new Set(findings.map(finding => finding.affectedFile));
        const breaking = evidence.filter(item => item.severity === 'breaking').length;
        const summary = [
          `${report.changedFiles.length} changed file(s) against ${report.baseline}; ${affected.size} file(s) import them; ${evidence.length} contract or infrastructure change(s), ${breaking} breaking.`,
          ...evidence.slice(0, 10).map(item => `- [${item.severity}] ${item.subject} (${item.file})`),
          ...[...affected].slice(0, 10).map(file => `- affected: ${file}`),
          ...(report.limitations.length ? [`Limitations: ${report.limitations.join(', ')}`] : []),
        ].join('\n');
        return {
          summary,
          data: {
            baseline: report.baseline, changedFiles: report.changedFiles.map(file => ({ path: file.path, status: file.status })),
            affectedFiles: [...affected], findings: findings.slice(0, MAX_FINDINGS), evidence: evidence.slice(0, MAX_EVIDENCE),
            coverage: report.coverage, limitations: report.limitations,
          },
        };
      },
    }),
  ] as unknown as ServerDefinition['tools'],
});

export default server;

if (process.argv[2] === 'mcp') { void serveStdio(server); }
