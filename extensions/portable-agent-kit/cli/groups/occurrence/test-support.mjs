// Test-only synthetic contracts. Never used as production adapters or snapshots.
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sha256 } from '../../common/core.mjs';
export const runGit = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' } }).trim();
export async function writeJSON(p, v) { await fs.writeFile(p, JSON.stringify(v, null, 2) + '\n', { mode: 0o600 }); }
export async function syntheticFixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'agent-kit-occ-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'); await fs.mkdir(repo); runGit(repo, ['init', '-q']);
  const featurePath = 'source/widget.feature', definitionPath = 'source/definitions.mjs', adapterPath = 'source/adapter.mjs', bindingsPath = 'source/scenario-bindings.json', manifestPath = 'source/binding-manifest.json';
  const sourceText = 'When I activate "Duplicate"'; const registration = 'When("synthetic", () => executeSourceStep("activate-control-when"));';
  const feature = sourceText + '\n'; const binding = { id: 'campaign-list:67--step-69', stepIndex: 1, sourceText, definitionId: 'activate-control-when', sourceLine: 1, regex: '^synthetic$' };
  const blobs = { [featurePath]: feature, [definitionPath]: registration + '\n', [adapterPath]: 'export const synthetic = true;\n', [bindingsPath]: JSON.stringify({ scenarios: [{ sourceId: 'campaign-list:67', featurePath, featureHash: sha256(feature), bindings: [binding] }] }) + '\n', [manifestPath]: JSON.stringify({ sourceSteps: [{ id: 'source-751b8d7fabdeec62', fullText: sourceText, occurrences: [{ scenarioId: 'campaign-list:67', stepIndex: 1 }] }], definitions: [{ id: 'activate-control-when', regex: '^synthetic$' }], matchMatrix: [{ sourceStepId: 'source-751b8d7fabdeec62', definitionId: 'activate-control-when' }] }) + '\n' };
  await fs.mkdir(path.join(repo, 'source'));
  for (const [p, content] of Object.entries(blobs)) await fs.writeFile(path.join(repo, p), content);
  runGit(repo, ['add', '--', 'source']); runGit(repo, ['-c', 'user.name=Synthetic fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Synthetic source']);
  const commit = runGit(repo, ['rev-parse', 'HEAD']);
  const occurrence = { scenarioId: 'campaign-list:67', stepIndex: 1 };
  const mapping = { occurrences: [occurrence], status: 'in_progress', bindingId: binding.id, definitionFile: definitionPath, adapterFile: adapterPath };
  const step = { step: sourceText, acceptanceCriteria: [], 'test-cases': [], 'execution-action': null, 'observable-oracle': null, 'scenario-context': null, occurrences: [occurrence], implementations: [mapping], verification: { testCases: [], command: null, result: null, evidence: [], executions: [] } };
  const catalog = { $schema: './schema/widget-step-patterns.schema.json', scenarioSpecification: { 'campaign-list:67': 'specified' }, patterns: [{ id: 'activate-control-when', name: 'Synthetic', category: 'ui-interaction', type: 'exact', description: 'Synthetic fixture, not authentic source', unification: { strategy: 'Synthetic', parameters: [], boundary: 'Synthetic' }, steps: [step] }] };
  const catalogPath = path.join(root, 'catalog.json'); await writeJSON(catalogPath, catalog); const catalogHash = sha256(await fs.readFile(catalogPath));
  const featureLocation = { path: featurePath, line: 1, commit }; const sourceLocation = { path: definitionPath, commit, startLine: 1, endLine: 1 }; const bindingSourceLocation = { path: bindingsPath, commit, startLine: 1, endLine: 1 };
  const refs = [{ file: 'catalog.json', sha256: catalogHash, stepPointer: '/patterns/0/steps/0', occurrencePointer: '/patterns/0/steps/0/occurrences/0', implementationPointer: '/patterns/0/steps/0/implementations/0' }];
  const usage = { occurrenceId: 'campaign-list:67/1', widget: 'campaign-list', sourceStepId: 'source-751b8d7fabdeec62', sourceText, featureLocation, bindingId: binding.id, bindingSourceLocation, adapterFile: adapterPath, adapterKind: 'synthetic', implementationStatus: 'in_progress', mappingPointer: '/patterns/0/steps/0/implementations/0', catalogReferences: refs };
  const record = { ...usage, occurrence, scenarioSpecification: 'specified', definitionId: 'activate-control-when', registrationSourceLocation: sourceLocation, catalogStepPointer: '/patterns/0/steps/0', catalogStepText: sourceText, mapping, binding, exactFeatureLine: sourceText, implementationWork: { history: [{ reference: 'result:synthetic-history#1', targetOutcome: null }], scenarioExecution: null, helperQualification: null } };
  const extraction = { metadata: { catalogPath: 'catalog.json', catalogSha256: catalogHash, catalogSha256AfterExtraction: catalogHash, sourceCommit: commit, filter: 'scenarioSpecification[occurrence.scenarioId] == specified AND occurrence implementation.status == in_progress', sourceMethod: 'git show <pinned commit>:<path> only; no shared adapter worktree or index content used.' }, counts: { selectedOccurrences: 1 }, widgetBreakdown: [], sourceFiles: Object.entries(blobs).map(([p, content]) => ({ path: p, commit, sha256: sha256(content), bytes: Buffer.byteLength(content) })), unresolvedSourceReferences: [], unresolvedCatalogReferences: [], definitions: [{ definitionId: 'activate-control-when', sourceLocation, exactRegistrationSource: registration, selectedUsageCount: 1, selectedUsages: [usage] }], occurrences: [record], catalogStepRecords: [], supplementalImplementationWork: [] };
  const inputPath = path.join(root, 'extraction.json'); await writeJSON(inputPath, extraction);
  return { root, repo, commit, catalog, extraction, catalogPath, inputPath, record, usage, step, binding, sourceLocation, blobs };
}
