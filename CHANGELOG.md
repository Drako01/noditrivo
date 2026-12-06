# Changelog

## [0.2.0] — 2026-12-06
- MCP server (`dist/mcp.mjs`, built with `@armotusitio/mcp-kit`): Lola in the ArmotuSitio IDE, Claude Code, Codex and any MCP client can run `noditrivo_analyze_change_impact`, the same offline, read-only analysis as the panel. Start it with `node dist/mcp.mjs mcp`.
- The analysis pipeline moved to `src/core/pipeline.ts`, shared by the panel and the MCP server; the panel behaves as before.

## [0.1.1] — 2026-11-08
- Add the Marketplace and Open VSX extension icon (the 0.1.0 listing was created without one).

## 0.1.0
- Git baseline diff with direct JS/TS import evidence (untracked files, renames, unsaved editors).
- OpenAPI breaking-change and SQL migration analyzers with versioned, deduplicated evidence.
- Docker Compose, Kubernetes and Terraform static analyzers.
- Incremental content-addressed analysis cache with invalidation, validated persistence and deterministic replay.
- Comparison with the previous analysis: new, existing and resolved findings.
- English/Spanish localization.
- Threat model, security tests, simulated-host functional tests, performance budgets and VSIX smoke test.
