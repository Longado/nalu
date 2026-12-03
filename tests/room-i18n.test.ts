import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-ignore plain-JS web module
import { EN, SERVER_EN, SERVER_PATTERNS } from '../room/web/i18n.js';

const source = readFileSync(new URL('../room/web/room.js', import.meta.url), 'utf8');
const unquote = (raw: string) => raw.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c));
const keys = [...source.matchAll(/(?<![\w.$])t\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")/g)].map(m => unquote(m[1] ?? m[2]));
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

test('every t() literal in room.js has an English entry', () => {
  assert.ok(keys.length > 300, `found only ${keys.length} t() calls`);
  const missing = [...new Set(keys)].filter(k => !(k in EN));
  assert.deepEqual(missing, []);
});

test('English entries keep the placeholders of their Chinese source', () => {
  for (const [zh, en] of Object.entries(EN) as [string, unknown][]) {
    if (typeof en === 'function') {
      assert.equal(typeof en(Object.fromEntries(placeholders(zh).map(k => [k, 2]))), 'string', zh);
      continue;
    }
    assert.equal(typeof en, 'string', zh);
    // Chinese may stay only where the source has it too (a real folder name, say).
    for (const ch of (en as string).match(/[\u3400-\u9fff]/g) ?? []) assert.ok(zh.includes(ch), `${zh} → ${en}`);
    for (const name of placeholders(en as string)) assert.ok(placeholders(zh).includes(name), `${zh} → ${en}: {${name}}`);
  }
});

test('server messages translate by exact text or pattern', () => {
  assert.equal(SERVER_EN['名字或密码不对'], 'Wrong name or password');
  const translate = (text: string) => {
    for (const [pattern, english] of SERVER_PATTERNS as [RegExp, (...a: string[]) => string][]) {
      const m = text.match(pattern);
      if (m) return english(...m.slice(1));
    }
    return text;
  };
  assert.equal(translate('标题不能为空'), "Title can't be empty");
  assert.equal(translate('文档最多 50000 个字，现在 50001 个'), 'A doc can be at most 50000 characters (now 50001)');
  assert.equal(translate('最多同时有 10 个没用掉的邀请码，先作废几个'), 'You can have at most 10 unused invite codes. Cancel some first.');
});
