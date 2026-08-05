import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFunctions, mergeIntoIndex, renderIndex, parseIndexFile,
  functionIndexPath, readFunctionIndex, writeFunctionIndex,
} from '../src/funcindex';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

test('parseFunctions finds function declarations with line numbers', () => {
  const src = [
    '// header comment',
    'export function handleClick() {',
    '  const x = 1;',
    '}',
    '',
    'export const getToken = () => {',
    '  return "x";',
    '};',
    '',
    'async function loadData() {',
    '  await fetch("/x");',
    '}',
  ].join('\n');
  const got = parseFunctions(src);
  const names = got.map(g => g.name);
  assert.ok(names.includes('handleClick'), 'finds handleClick');
  assert.ok(names.includes('getToken'), 'finds const-arrow getToken');
  assert.ok(names.includes('loadData'), 'finds async function loadData');
  const hc = got.find(g => g.name === 'handleClick')!;
  assert.equal(hc.line, 2, 'handleClick is on line 2');
  const gt = got.find(g => g.name === 'getToken')!;
  assert.equal(gt.line, 6, 'getToken const is on line 6');
});

test('parseFunctions handles classes, interfaces, types, enums', () => {
  const src = [
    'export class UserService {',
    '  login() {}',
    '}',
    'export interface User { id: number }',
    'type Status = "ok" | "err"',
    'export enum Role { Admin, User }',
  ].join('\n');
  const names = parseFunctions(src).map(g => g.name);
  assert.ok(names.includes('UserService'));
  assert.ok(names.includes('User'));
  assert.ok(names.includes('Status'));
  assert.ok(names.includes('Role'));
});

test('parseFunctions dedupes same name and keeps first line', () => {
  const src = 'function a() {}\nfunction a() {}\n';
  const got = parseFunctions(src);
  const a = got.filter(g => g.name === 'a');
  assert.equal(a.length, 1, 'one entry per name');
  assert.equal(a[0].line, 1);
});

test('mergeIntoIndex updates line for same file and replaces moved names', () => {
  const existing: any[] = [
    { name: 'saveUser', file: 'src/a.ts', line: 10 },
    { name: 'loadUser', file: 'src/a.ts', line: 20 },
  ];
  const fresh = [{ name: 'saveUser', file: 'src/a.ts', line: 15 }];
  const merged = mergeIntoIndex(existing, fresh);
  assert.equal(merged.find(e => e.name === 'saveUser')!.line, 15, 'updated line');
  assert.equal(merged.find(e => e.name === 'loadUser')!.line, 20, 'untouched kept');

  // name moved to another file → old entry replaced
  const moved = mergeIntoIndex(merged, [{ name: 'saveUser', file: 'src/b.ts', line: 3 }]);
  const save = moved.filter(e => e.name === 'saveUser');
  assert.equal(save.length, 1, 'only one saveUser after move');
  assert.equal(save[0].file, 'src/b.ts');
});

test('mergeIntoIndex with empty fresh keeps existing', () => {
  const existing = [{ name: 'a', file: 'x.ts', line: 1 }];
  assert.deepEqual(mergeIntoIndex(existing, []), existing);
});

test('renderIndex formats file:line — name and caps at max', () => {
  const entries = [
    { name: 'foo', file: 'src/a.ts', line: 3 },
    { name: 'bar', file: 'src/b.ts', line: 8 },
  ];
  const text = renderIndex(entries, 10);
  assert.match(text, /src\/a\.ts:3 — foo/);
  assert.match(text, /src\/b\.ts:8 — bar/);

  const many = Array.from({ length: 15 }, (_, i) => ({ name: `f${i}`, file: `src/x${i}.ts`, line: i + 1 }));
  const capped = renderIndex(many, 10);
  assert.match(capped, /\(5 more/);
});

test('parseIndexFile round-trips written entries and ignores comments/header', () => {
  const text = [
    '# header',
    '',
    'src/a.ts:3 — foo',
    'src/b.ts:8 — bar',
    '... (2 more; use repo_map)',
  ].join('\n');
  const entries = parseIndexFile(text);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], { file: 'src/a.ts', line: 3, name: 'foo' });
});

test('functionIndexPath and write/read round-trip on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'funcindex-'));
  try {
    const ws = join(dir, 'proj');
    writeFunctionIndex(ws, [
      { name: 'saveUser', file: 'src/a.ts', line: 12 },
      { name: 'renderCard', file: 'src/components/Card.tsx', line: 40 },
    ]);
    assert.ok(existsSync(functionIndexPath(ws)), 'index file exists');
    const back = readFunctionIndex(ws);
    assert.equal(back.length, 2);
    assert.ok(back.some(e => e.name === 'saveUser' && e.line === 12));
    assert.ok(back.some(e => e.name === 'renderCard' && e.file === 'src/components/Card.tsx'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readFunctionIndex returns [] when file missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'funcindex-empty-'));
  try {
    assert.deepEqual(readFunctionIndex(join(dir, 'nope')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
