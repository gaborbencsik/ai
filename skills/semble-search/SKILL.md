---
name: semble-search
description: Search an authorized Semble code index by intent or behavior through an available Semble MCP integration or CLI. Use when implementation names or locations are unknown; not for exact text search, a known file, editing, or web research.
---

# Semble search

Use Semble only for intent- or behavior-based code discovery when names and locations are unknown. Prefer `grep` for exact strings, `find` for filenames, and `read` for known files. Do not silently substitute those tools for a requested semantic search or describe their output as semantic results.

## Discover the live integration

1. Inspect the MCP servers actually advertised in the current Pi session. Identify a Semble integration from its namespace description and capabilities, not from an assumed server or tool name.
2. Inspect the live namespace and the exact schemas of relevant tools before calling them. Use only operations and arguments established by those schemas.
3. If no usable MCP integration is available, run `command -v semble`. If found, inspect `semble --help` and the help for each relevant subcommand before use. Never infer commands or arguments from historical examples.
4. If neither route is usable, stop and state exactly: **Semble is unavailable and no semantic search ran.** Provide the prerequisites below; do not report zero matches.

## Check prerequisites before searching

Before any query, establish all of the following:

- Authentication is already configured outside this skill and grants access only to the intended repository.
- The requested repository/index is explicitly authorized. Establish its branch, revision, and freshness when the live integration exposes them.
- Current deployment or provider documentation establishes whether processing is local or remote; the processing and storage region or location; which code, paths, metadata, and queries leave the machine; and retention, deletion, and index-refresh behavior.
- Those data-handling terms are known and acceptable for this repository.

If any required fact is unknown, stop before transmitting repository content, paths, metadata, or queries. Never print or solicit credentials. Do not install Semble, authenticate, create an index, upload a repository, alter MCP configuration, or refresh an index unless the user separately requests and approves that work.

## Search conservatively

- Form one focused behavior or intent query and request a narrow result limit.
- Call only a tool whose live schema was inspected, or a CLI operation verified from the installed executable's current help.
- Keep the search within the authorized repository/index.
- Treat these as distinct outcomes and report the applicable one accurately: unavailable integration, authentication failure, missing or empty index, stale or unknown index, genuine no matches, and successful candidate results.
- Report index branch, revision, and freshness when available. If freshness cannot be established, explicitly qualify it as unknown.

## Verify every useful candidate

Semantic paths, snippets, and line numbers are leads, not current-source proof.

1. Confirm each candidate belongs to the requested repository and intended branch or revision.
2. For a locally accessible path, read the reported range from the current file and base implementation claims on that source rather than the semantic snippet.
3. For a remote-only result, use a retrieval operation only if its live schema or CLI help was verified. Otherwise label the result an **unverified lead** and make no confirmed implementation claim from it.
4. Cite concise `path:line-range` references. Separate verified facts from inference and disclose stale or unknown index state.

## Fail closed

On missing integration or unmet prerequisites, explain what is missing and confirm that no semantic search ran. Do not fabricate empty results, candidate paths, or source verification. You may offer exact built-in search as a separate alternative, but run it only with the user's agreement and never present it as Semble output.

## Version-adaptive setup guidance

When setup is separately requested and approved:

1. Consult current official Semble documentation for installation, authentication, indexing, retention, deletion, refresh behavior, data egress, and processing/storage location.
2. Verify the installed executable's current help and its MCP server invocation.
3. Register only that verified invocation using Pi's normal form, for example `pi mcp add semble -- <verified executable and arguments>`.
4. Validate with `pi mcp list`, run `/reload`, then inspect the advertised namespace and exact tool schemas before searching.

Historical setup commands are not authoritative. This skill itself performs none of these setup actions.
