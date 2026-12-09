import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { formatMemoryBlockRich } from '../src/memory/inject.ts';
import { parseMdLine, readContext } from '../src/memory/context.ts';
import { derivationFor } from '../src/memory/derived.ts';
import { XingTuanWorld } from '../src/world.ts';
import { XINGTUAN_DEFAULTS } from '../src/config.ts';

const day = '2026-11-30';
const now = Date.parse(`${day}T12:00:00Z`);
const chat = 'private:100000001';
const file = `${day}/私聊（100000001）.md`;
const scope = { chat, ownerId: '100000001' };

function entry(id, text, line, extra = {}) {
  return {
    id, text, t: `${day}T10:00:0${line - 1}`, region: 'fact', tags: [], level: 'normal',
    weight: 4, hits: 0, lastHitAt: '', valence: 0,
    src: { file, line, speaker: '主人', speakerId: '100000001', chat, msgId: String(line) },
    ...extra,
  };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xingtuan-context-eligibility-'));
  const memory = join(root, 'memory');
  mkdirSync(join(memory, day), { recursive: true });
  const rows = [entry('before', 'BEFORE_VALID_项目材料已经归档', 1), entry('anchor', 'ANCHOR_项目目录已经确认', 2), entry('after', 'AFTER_VALID_服务已经启动', 3)];
  const archive = rows.map((row) => `- ${row.t.slice(11)} **主人**(QQ:100000001)：#${row.src.msgId} ${row.text}`).join('\n');
  writeFileSync(join(memory, file), archive);
  const render = (entries = rows, options = {}) => formatMemoryBlockRich([rows[1]], {
    memoryDir: memory, withContext: true, maxChars: 1600, eligibleContextEntries: entries,
    contextScope: scope, contextTemporal: { asOf: now }, ...options,
  });
  return { root, memory, rows, archive, render, close() {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(basename(root).startsWith('xingtuan-context-eligibility-'));
    rmSync(root, { recursive: true, force: true });
  } };
}

test('资格已确认的同会话原文邻行保留，缺少资格输入则不读取邻行', () => {
  const current = fixture();
  try {
    assert.match(current.render(), /↳ 前一句.*BEFORE_VALID/);
    assert.match(current.render(), /↳ 后一句.*AFTER_VALID/);
    assert.doesNotMatch(current.render(current.rows, { eligibleContextEntries: undefined }), /BEFORE_VALID|AFTER_VALID/);
    assert.doesNotMatch(current.render(current.rows, { contextScope: undefined }), /BEFORE_VALID|AFTER_VALID/);
  } finally { current.close(); }
});

test('归档、拒绝、隐藏、失效、尚未生效和跨会话邻行均不进入召回', () => {
  const current = fixture();
  try {
    for (const extra of [
      { state: 'archived' }, { state: 'rejected' }, { state: 'pending' }, { hidden: true }, { invalid: true },
      { validity: { validFrom: '2099-01-01', recordedAt: day } },
      { validity: { validTo: '2026-11-01', recordedAt: day } },
      { src: { ...current.rows[0].src, chat: 'private:200000002' } },
    ]) {
      const before = { ...current.rows[0], ...extra };
      const after = { ...current.rows[2], ...extra, src: extra.src ? { ...current.rows[2].src, chat: extra.src.chat } : current.rows[2].src };
      const output = current.render([before, current.rows[1], after]);
      assert.doesNotMatch(output, /BEFORE_VALID|AFTER_VALID/);
      assert.match(output, /ANCHOR/);
    }
  } finally { current.close(); }
});

test('未知邻行及来源已失效的派生邻行不输出', () => {
  const current = fixture();
  try {
    assert.doesNotMatch(current.render([current.rows[1]]), /BEFORE_VALID|AFTER_VALID/);
    const source = entry('source', '独立原始材料', 4);
    const derived = { ...current.rows[0], derivation: derivationFor('reflection', [source], new Date(now).toISOString()) };
    const rejectedSource = { ...source, state: 'rejected' };
    assert.doesNotMatch(current.render([derived, current.rows[1], rejectedSource]), /BEFORE_VALID|AFTER_VALID/);
  } finally { current.close(); }
});

test('文件行号、正文、说话人、消息ID或内容时间不匹配时不附加原文', () => {
  const current = fixture();
  try {
    for (const extra of [
      { text: '已纠正成不同正文' },
      { t: `${day}T11:00:00` },
      { src: { ...current.rows[0].src, line: 4 } },
      { src: { ...current.rows[0].src, speaker: '另一人' } },
      { src: { ...current.rows[0].src, speakerId: '200000002' } },
      { src: { ...current.rows[0].src, msgId: '999' } },
      { src: { ...current.rows[0].src, file: `${day}/另一个文件.md` } },
    ]) {
      assert.doesNotMatch(current.render([{ ...current.rows[0], ...extra }, current.rows[1]]), /BEFORE_VALID/);
    }
    const changedAnchor = { ...current.rows[1], text: '锚点已被纠正' };
    assert.doesNotMatch(current.render([current.rows[0], changedAnchor, current.rows[2]]), /BEFORE_VALID|AFTER_VALID/);
  } finally { current.close(); }
});

test('时间词归一后与已确认条目一致时可以附加邻行', () => {
  const current = fixture();
  try {
    const text = '今天项目材料已经归档';
    writeFileSync(join(current.memory, file), current.archive.replace(current.rows[0].text, text));
    const before = { ...current.rows[0], text: '11月30日项目材料已经归档' };
    const output = current.render([before, current.rows[1]]);
    assert.match(output, /↳ 前一句.*今天项目材料已经归档/);
  } finally { current.close(); }
});

test('上下文读取拒绝相对越界、绝对路径、Windows路径、非法行号', () => {
  const current = fixture();
  try {
    const outside = join(current.root, 'outside.md');
    writeFileSync(outside, '- 10:00:00 **主人**：OUTSIDE_SECRET');
    for (const unsafe of [relative(current.memory, outside), '..\\outside.md', outside, 'C:\\private\\outside.md', 'C:outside.md', '\\\\server\\share\\outside.md', 'safe.md:stream']) {
      assert.deepEqual(readContext(current.memory, { file: unsafe, line: 1 }), { before: [], after: [] });
    }
    for (const line of [0, -1, 1.5, Infinity, NaN]) {
      assert.deepEqual(readContext(current.memory, { file, line }), { before: [], after: [] });
    }
    assert.equal(readContext(current.memory, { file, line: 2 }).at.text, current.rows[1].text);
  } finally { current.close(); }
});

test('上下文读取拒绝通过符号链接或junction逃逸记忆目录', (t) => {
  const current = fixture();
  try {
    const outside = join(current.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.md'), '- 10:00:00 **主人**：OUTSIDE_LINK_SECRET');
    try {
      symlinkSync(outside, join(current.memory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        t.diagnostic('当前环境无权限创建符号链接或 junction，联接逃逸分支未覆盖');
        return;
      }
      throw err;
    }
    assert.deepEqual(readContext(current.memory, { file: 'linked/secret.md', line: 1 }), { before: [], after: [] });
  } finally { current.close(); }
});

test('流水解析保留明确说话人和消息ID，正文不含平台前缀', () => {
  assert.deepEqual(parseMdLine('- 10:00:00 **主人**(QQ:100000001)：：#-123 正文', 4), {
    t: '10:00:00', speaker: '主人', speakerId: '100000001', msgId: '-123', text: '正文', line: 4,
  });
});

test('实际工具检索保留合法邻行并阻断归档和未来邻行', async () => {
  const current = fixture();
  const config = structuredClone(XINGTUAN_DEFAULTS);
  config.memory.dir = current.memory;
  config.memory.ownerId = scope.ownerId;
  config.memory.recall.semantic = false;
  config.memory.recall.fidelity = false;
  config.memory.recall.topK = 1;
  config.memory.recall.blockChars = 1600;
  config.memory.recall.maxMs = 10000;
  config.memory.rules.enabled = false;
  const event = {
    cursor: 1, type: 'desktop-pet.message', source: 'desktop-pet', origin: 'external',
    ts: new Date().toISOString(), text: current.rows[1].text, meta: { text: current.rows[1].text },
  };
  const world = new XingTuanWorld({ cfg: config, secret: () => '' });
  world.host = { log: { info() {}, warn() {}, debug() {} }, store: { latestCursor: () => 1, range: () => [event] } };
  try {
    const entriesFile = join(current.memory, 'entries.jsonl');
    writeFileSync(entriesFile, current.rows.map(JSON.stringify).join('\n') + '\n');
    const tool = world.tools().find((candidate) => candidate.name === 'xingtuan_memory');
    assert.ok(tool);
    const valid = await tool.handler({ query: current.rows[1].text });
    assert.match(valid, /↳ 前一句.*BEFORE_VALID/);
    assert.match(valid, /↳ 后一句.*AFTER_VALID/);
    const changed = [
      { ...current.rows[0], state: 'archived' }, current.rows[1],
      { ...current.rows[2], validity: { validFrom: '2099-01-01', recordedAt: day } },
    ];
    writeFileSync(entriesFile, changed.map(JSON.stringify).join('\n') + '\n');
    world.memoryCache = null;
    world.onTurnEnded();
    const protectedOutput = await tool.handler({ query: current.rows[1].text });
    assert.match(protectedOutput, /ANCHOR/);
    assert.doesNotMatch(protectedOutput, /BEFORE_VALID|AFTER_VALID/);
  } finally {
    await world.stop();
    current.close();
  }
});
