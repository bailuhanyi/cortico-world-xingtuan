import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as filesystem from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { enqueueCover, FALLBACK_QUEUE_DIRS, pendingCount } from '../src/cover.ts';

const fixtureRoot = filesystem.mkdtempSync(join(tmpdir(), 'xingtuan-cover-regression-'));
const originalFallbacks = FALLBACK_QUEUE_DIRS.splice(0);
let queueIndex = 0;

function queue(withKey = true) {
  const directory = join(fixtureRoot, `queue-${queueIndex++}`);
  filesystem.mkdirSync(directory);
  if (withKey) filesystem.writeFileSync(join(directory, '.queue.key'), 'synthetic-cover-key\n');
  return directory;
}

function accept(ticket, directory, stamp = 1001) {
  const result = enqueueCover(ticket, { queueDir: directory, now: stamp });
  assert.equal(result.ok, true, result.error);
  return result;
}

after(() => {
  FALLBACK_QUEUE_DIRS.splice(0, FALLBACK_QUEUE_DIRS.length, ...originalFallbacks);
  const cleanupTarget = relative(resolve(tmpdir()), resolve(fixtureRoot));
  assert.ok(cleanupTarget.startsWith('xingtuan-cover-regression-') && !cleanupTarget.includes('..'));
  filesystem.rmSync(fixtureRoot, { recursive: true, force: true });
});

test('相同请求按归一曲名、实际目标及有效时长去重，保留签名', () => {
  const directory = queue();
  const first = accept({ sing: '《合成曲》', qq: 100000001 }, directory);
  const duplicate = accept({ sing: '合成曲', qq: '100000001', dur: 45 }, directory, 1002);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.file, first.file);
  assert.equal(pendingCount(directory), 1);
  assert.equal(JSON.parse(filesystem.readFileSync(first.file, 'utf8')).sig, 'synthetic-cover-key');
});

test('不同收件人、群、时长、整首和干声的同名请求不会互相吞掉', () => {
  const directory = queue();
  const base = { sing: '合成曲', qq: '100000001', dur: 45 };
  const tickets = [
    base,
    { ...base, qq: '100000002' },
    { ...base, group: '200000001' },
    { ...base, dur: 30 },
    { ...base, full: true },
    { ...base, acapella: true },
  ];
  for (const ticket of tickets) assert.notEqual(accept(ticket, directory).duplicate, true);
  assert.equal(pendingCount(directory), tickets.length);
});

test('明确整首的两种表示保持相同请求语义', () => {
  const directory = queue();
  const first = accept({ sing: '合成整首', qq: '100000001', full: true, dur: 45 }, directory);
  const duplicate = accept({ sing: '合成整首', qq: '100000001', dur: 0 }, directory, 1002);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.file, first.file);
});

test('force=true 跳过队列判重并保留强制重做字段', () => {
  const directory = queue();
  const ticket = { sing: '合成重做', qq: '100000001', dur: 45 };
  accept(ticket, directory);
  const forced = accept({ ...ticket, force: true }, directory);
  assert.notEqual(forced.duplicate, true);
  assert.equal(pendingCount(directory), 2);
  assert.equal(JSON.parse(filesystem.readFileSync(forced.file, 'utf8')).force, true);
});

test('同毫秒多个不同订单独占创建票据，不覆盖已有订单或文件', () => {
  const directory = queue();
  const stamp = 1793000000000;
  const existingFile = join(directory, `ticket-${stamp}.json`);
  filesystem.writeFileSync(existingFile, '{"sing":"已有票据","sig":"existing"}');
  const first = accept({ sing: '合成曲甲', qq: '100000001' }, directory, stamp);
  const second = accept({ sing: '合成曲乙', qq: '100000001' }, directory, stamp);
  assert.notEqual(first.file, second.file);
  assert.match(first.file, /ticket-1793000000000-[a-f\d-]+\.json$/);
  assert.equal(JSON.parse(filesystem.readFileSync(existingFile, 'utf8')).sig, 'existing');
  assert.equal(JSON.parse(filesystem.readFileSync(first.file, 'utf8')).sing, '合成曲甲');
  assert.equal(JSON.parse(filesystem.readFileSync(second.file, 'utf8')).sing, '合成曲乙');
  assert.equal(pendingCount(directory), 3);
});

test('指定来源、起点、显示名和直接发送文件不被仅同名的订单吞掉', () => {
  const directory = queue();
  const base = { sing: '合成曲', qq: '100000001', dur: 45 };
  const tickets = [
    base,
    { ...base, url: 'https://example.invalid/source-a' },
    { ...base, reuseUrl: 'https://example.invalid/source-a' },
    { ...base, start: 0 },
    { ...base, start: 30 },
    { ...base, title: '合成显示名' },
    { ...base, send_only: true, file: 'synthetic-a.wav' },
    { ...base, send_only: true, file: 'synthetic-b.wav' },
  ];
  for (const ticket of tickets) assert.notEqual(accept(ticket, directory).duplicate, true);
  assert.equal(pendingCount(directory), tickets.length);
});

test('缺少密钥时明确失败，空字段仍不写入票据', () => {
  const missing = enqueueCover({ sing: '不能接收' }, { queueDir: queue(false) });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /queue\.key/);
  const result = accept({ sing: '合成曲', dur: NaN, group: '', title: undefined }, queue());
  const ticket = JSON.parse(filesystem.readFileSync(result.file, 'utf8'));
  assert.equal(Object.hasOwn(ticket, 'dur'), false);
  assert.equal(Object.hasOwn(ticket, 'group'), false);
  assert.equal(Object.hasOwn(ticket, 'title'), false);
});

test('首选目录写入失败时备用目录也以独占模式保留已有票据', () => {
  const primary = queue();
  const fallback = queue();
  const stamp = 1001;
  const existingFile = join(fallback, `ticket-${stamp}.json`);
  filesystem.writeFileSync(existingFile, '{"sing":"备用已有票据"}');
  FALLBACK_QUEUE_DIRS.push(fallback);
  const originalWrite = filesystem.default.writeFileSync;
  filesystem.default.writeFileSync = function (file, ...parameters) {
    if (String(file).startsWith(primary)) {
      const error = new Error('synthetic inaccessible primary');
      error.code = 'EACCES';
      throw error;
    }
    return originalWrite.call(this, file, ...parameters);
  };
  syncBuiltinESMExports();
  try {
    const result = accept({ sing: '备用新票据', qq: '100000001' }, primary, stamp);
    assert.ok(result.file.startsWith(fallback));
    assert.equal(JSON.parse(filesystem.readFileSync(existingFile, 'utf8')).sing, '备用已有票据');
    assert.equal(JSON.parse(filesystem.readFileSync(result.file, 'utf8')).sing, '备用新票据');
    assert.equal(pendingCount(fallback), 2);
  } finally {
    filesystem.default.writeFileSync = originalWrite;
    syncBuiltinESMExports();
    FALLBACK_QUEUE_DIRS.splice(0);
  }
});
