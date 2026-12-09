import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnoseCorrections, inspectCorrections } from './detect-invalid-corrections.mjs';

const directory = mkdtempSync(join(tmpdir(), 'xingtuan-correction-diagnostics-'));
const script = fileURLToPath(new URL('./detect-invalid-corrections.mjs', import.meta.url));
const entry = (id, extra = {}) => ({ id, text: 'PRIVATE_TEXT_MUST_NOT_APPEAR_IN_REPORT', rev: 1, state: 'active', ...extra });
const codes = (report) => report.findings.map((finding) => finding.code);

after(() => {
  const cleanupTarget = relative(resolve(tmpdir()), resolve(directory));
  assert.ok(cleanupTarget.startsWith('xingtuan-correction-diagnostics-') && !cleanupTarget.includes('..'));
  rmSync(directory, { recursive: true, force: true });
});

test('检测被巩固误伤的最新纠正版，只报告元数据，不修改输入', () => {
  const rows = [
    entry('root', { state: 'superseded', replacedBy: 'root_r2' }),
    entry('root_r2', { correctedFrom: 'root', rev: 2, invalid: true, dupOf: 'root' }),
  ];
  const original = JSON.stringify(rows);
  const report = diagnoseCorrections(rows);
  assert.ok(codes(report).includes('invalid-active-correction-without-live-successor'));
  assert.ok(codes(report).includes('version-chain-without-live-head'));
  assert.equal(JSON.stringify(report).includes('PRIVATE_TEXT'), false);
  assert.equal(report.readOnly, true);
  assert.equal(report.restorable, false);
  assert.equal(JSON.stringify(rows), original);
});

test('正常纠正与回滚链不误报，人工归档或拒绝末版不标为失活事故', () => {
  const rows = [
    entry('root', { state: 'superseded', replacedBy: 'root_r2' }),
    entry('root_r2', { correctedFrom: 'root', rev: 2, state: 'rolled_back', replacedBy: 'root_r2_rb3' }),
    entry('root_r2_rb3', { correctedFrom: 'root', rev: 3, rbStep: 1 }),
  ];
  assert.deepEqual(diagnoseCorrections(rows).findings, []);
  for (const state of ['archived', 'rejected', 'pending']) {
    rows[2] = { ...rows[2], state };
    assert.deepEqual(diagnoseCorrections(rows).findings, []);
  }
});

test('已有同链可用后继时，不把旧invalid纠正误判为最新纠正丢失', () => {
  const report = diagnoseCorrections([
    entry('root', { state: 'superseded', replacedBy: 'root_r2' }),
    entry('root_r2', { correctedFrom: 'root', rev: 2, invalid: true, replacedBy: 'root_r3' }),
    entry('root_r3', { correctedFrom: 'root', rev: 3 }),
  ]);
  assert.equal(codes(report).includes('invalid-active-correction-without-live-successor'), false);
});

test('活动状态严格匹配存储层定义，不把null或空状态视为active', () => {
  for (const state of [null, '']) {
    const report = diagnoseCorrections([
      entry('root', { state: 'superseded', replacedBy: 'next' }),
      entry('next', { correctedFrom: 'root', rev: 2, state, invalid: true }),
    ]);
    assert.equal(codes(report).includes('invalid-active-correction-without-live-successor'), false);
    assert.ok(codes(report).includes('version-chain-without-live-head'));
  }
});

test('报告重复id、同时生效的版本、断链及跨链后继', () => {
  assert.ok(codes(diagnoseCorrections([entry('same'), entry('same')])).includes('duplicate-entry-id'));
  assert.ok(codes(diagnoseCorrections([entry('root'), entry('next', { correctedFrom: 'root', rev: 2 })])).includes('multiple-live-versions'));
  assert.ok(codes(diagnoseCorrections([entry('next', { correctedFrom: 'absent', rev: 2 })])).includes('missing-correction-root'));
  assert.ok(codes(diagnoseCorrections([entry('root', { state: 'superseded', replacedBy: 'absent' })])).includes('missing-replacement'));
  assert.ok(codes(diagnoseCorrections([entry('root', { state: 'superseded', replacedBy: 'other' }), entry('other')])).includes('replacement-crosses-chain'));
});

test('循环或倒序版本不会卡死，明确标为可疑元数据', () => {
  const report = diagnoseCorrections([
    entry('root', { state: 'superseded', rev: 2, replacedBy: 'next' }),
    entry('next', { correctedFrom: 'root', state: 'superseded', rev: 1, replacedBy: 'root' }),
  ]);
  assert.ok(codes(report).includes('replacement-cycle'));
  assert.ok(codes(report).includes('non-increasing-replacement-revision'));
});

test('显式读取保留物理行号和坏行提示，文件内容/时间与目录列表不变', () => {
  const file = join(directory, 'entries.jsonl');
  writeFileSync(file, '\uFEFF\n' + JSON.stringify(entry('root', { state: 'superseded', replacedBy: 'next' })) + '\nnot valid json\n' + JSON.stringify(entry('next', { correctedFrom: 'root', rev: 2, invalid: true })) + '\n');
  const before = readFileSync(file);
  const beforeStat = statSync(file);
  const beforeFiles = readdirSync(directory);
  const report = inspectCorrections(file);
  assert.deepEqual(readFileSync(file), before);
  assert.equal(statSync(file).mtimeMs, beforeStat.mtimeMs);
  assert.deepEqual(readdirSync(directory), beforeFiles);
  assert.deepEqual(report.parseErrors, [{ line: 3, reason: 'invalid-jsonl-entry' }]);
  assert.equal(report.findings.find((finding) => finding.code === 'invalid-active-correction-without-live-successor').line, 4);
  assert.match(report.sha256, /^[a-f\d]{64}$/);
  assert.equal(JSON.stringify(report).includes('PRIVATE_TEXT'), false);
});

test('命令行必须显式给文件，不接受输出文件或自动修复参数', () => {
  for (const parameters of [[], ['--entries'], ['--entries', 'unused', '--out', 'result.json'], ['--repair']]) {
    const result = spawnSync(process.execPath, [script, ...parameters], { cwd: directory, encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage:/);
    assert.equal(result.stdout, '');
  }
  assert.equal(readdirSync(directory).includes('result.json'), false);
  assert.throws(() => inspectCorrections(), /explicit/);
  assert.throws(() => inspectCorrections(directory), /regular JSONL file/);
});

test('命令行检查合成文件只输出JSON，未知路径仅报错不创建', () => {
  const target = join(directory, 'cli');
  mkdirSync(target);
  const file = join(target, 'entries.jsonl');
  writeFileSync(file, JSON.stringify(entry('root')) + '\n');
  const result = spawnSync(process.execPath, [script, '--entries', file], { cwd: dirname(script), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).readOnly, true);
  assert.deepEqual(readdirSync(target), ['entries.jsonl']);
  const missing = join(target, 'missing.jsonl');
  const failure = spawnSync(process.execPath, [script, '--entries', missing], { cwd: directory, encoding: 'utf8' });
  assert.equal(failure.status, 2);
  assert.match(failure.stderr, /inspection failed/);
  assert.deepEqual(readdirSync(target), ['entries.jsonl']);
});
