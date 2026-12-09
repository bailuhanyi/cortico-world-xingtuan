import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFixture } from './e2e/harness.mjs';
import { entry } from './e2e/fixtures.mjs';
import { checkpoint, diffCheckpoints, bisectEvaluations } from './memory-diagnostics.mjs';

test('诊断快照只存指纹，能定位源版本变化且不修改主库', async () => {
  const f = createFixture({ query: '诊断', entries: [entry('source', '不得复制的记忆正文')] });
  try {
    const file = join(f.dir, 'entries.jsonl');
    const original = readFileSync(file, 'utf8');
    const before = checkpoint(f.dir);
    assert.equal(readFileSync(file, 'utf8'), original);
    assert.equal(JSON.stringify(before).includes('不得复制'), false);
    assert.equal(before.restorable, false);
    writeFileSync(file, JSON.stringify(entry('source', '源正文更正', { rev: 2 })) + '\n');
    const after = checkpoint(f.dir);
    assert.deepEqual(diffCheckpoints(before, after).changed, ['source']);
    assert.deepEqual(diffCheckpoints(before, before).changed, []);
  } finally { await f.close(); }
});

const report = (passed) => ({ fixturesHash: 'f', systemHash: 's', provider: { model: 'same' }, results: [{ id: 'case', status: 'completed', score: { passed } }] });
test('二分仅接受可比且单调的已有结果', () => {
  assert.equal(bisectEvaluations([true, true, false, false].map(report), 'case').firstFailingIndex, 2);
  assert.equal(bisectEvaluations([true, true, false, false].map(report), 'case').mode, 'bisect-recorded-monotonic-results');
  assert.equal(bisectEvaluations([true, false, true].map(report), 'case').mode, 'linear-only');
  assert.equal(bisectEvaluations([false, true].map(report), 'case').mode, 'linear-only');
  assert.throws(() => bisectEvaluations([report(true), { ...report(false), fixturesHash: 'different' }], 'case'), /not-comparable/);
});
test('模型错误或缺题不当成语义失败；全通过不造回归点', () => {
  assert.equal(bisectEvaluations([report(true), { ...report(false), results: [{ id: 'case', status: 'infrastructure-error' }] }], 'case').mode, 'inconclusive');
  assert.equal(bisectEvaluations([report(true), report(true)], 'case').mode, 'no-failure');
});
