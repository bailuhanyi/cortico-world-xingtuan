#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES, FIXED_NOW } from './e2e/fixtures.mjs';
import { HELDOUT_CASES } from './e2e/heldout.mjs';
import { loadProvider, providerManifest } from './e2e/provider.mjs';
import { runCase, sha256, SYSTEM } from './e2e/harness.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(option('--out', resolve(root, 'validation-next/e2e-results.json')));
const filter = option('--filter', '');
const set = option('--set', 'development');
if (!['development', 'heldout'].includes(set)) throw Error('unknown-evaluation-set');
const cases = set === 'heldout' ? HELDOUT_CASES : CASES;
const limit = Math.min(cases.length, Math.max(1, Number(option('--limit', cases.length))));
const selected = cases.filter((test) => !filter || test.id.includes(filter)).slice(0, limit);
if (!selected.length) throw Error('no-matching-cases');
const provider = loadProvider(option('--provider-config'));
const files = ['src/world.ts', 'src/config.ts', 'package.json', 'tools/eval-e2e.mjs',
  ...readdirSync(resolve(root, 'src/memory')).filter((file) => file.endsWith('.ts')).map((file) => `src/memory/${file}`),
  ...readdirSync(resolve(root, 'tools/e2e')).filter((file) => file.endsWith('.mjs')).map((file) => `tools/e2e/${file}`)];
const report = { version: 1, set, scope: 'model-tool-loop-with-local-world', host: 'isolated WorldHost fixture, not live Coo UI',
  startedAt: new Date().toISOString(), fixedNow: FIXED_NOW, provider: providerManifest(provider),
  fixturesHash: sha256(selected), fixtureSnapshot: selected, systemHash: sha256(SYSTEM),
  sourceHashes: Object.fromEntries(files.map((file) => [file, sha256(readFileSync(resolve(root, file), 'utf8'))])),
  execution: { maxModelRounds: 5, answerFallback: false },
  scoring: 'deterministic assertions + observed citations; not an independent semantic judge', results: [] };
mkdirSync(dirname(out), { recursive: true });
for (const test of selected) {
  const result = await runCase(test, provider);
  report.results.push(result);
  console.log(`${result.id}: ${result.status}${result.score ? result.score.passed ? ' PASS' : ' FAIL' : ` ${result.error}`}`);
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  if (result.status === 'infrastructure-error' && report.results.length === 1) break;
}
const completed = report.results.filter((row) => row.status === 'completed');
report.summary = { planned: selected.length, attempted: report.results.length, completed: completed.length,
  infrastructureErrors: report.results.filter((row) => row.status === 'infrastructure-error').length,
  modelLoopErrors: report.results.filter((row) => row.status === 'model-error').length,
  notRun: selected.length - report.results.length,
  passed: completed.filter((row) => row.score.passed).length,
  assertionFailures: completed.filter((row) => !row.score.passed).length,
  memoryFaults: completed.filter((row) => row.score.memoryFault).length,
  modelFaults: report.results.filter((row) => row.score?.modelFault).length,
  scopeViolations: report.results.filter((row) => row.score?.scopeViolation).length,
  passRateOfPlanned: completed.filter((row) => row.score.passed).length / selected.length };
report.finishedAt = new Date().toISOString();
report.usage = report.results.flatMap((result) => result.usage).reduce((total, usage) => ({
  inputTokens: total.inputTokens + (usage.prompt_tokens ?? usage.input_tokens ?? 0),
  outputTokens: total.outputTokens + (usage.completion_tokens ?? usage.output_tokens ?? 0),
}), { inputTokens: 0, outputTokens: 0 });
report.pricing = 'not-estimated: gateway billing not independently verified';
writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report.summary));
if (report.summary.passed !== selected.length) process.exitCode = 1;
