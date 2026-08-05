import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { writeFunctionIndex, readIndexForTail } from '../src/funcindex';

test('readIndexForTail returns capped text for a populated index', () => {
  const dir = mkdtempSync(join(tmpdir(), 'func-tail-'));
  try {
    const ws = join(dir, 'proj');
    writeFunctionIndex(ws, [
      { name: 'toggleButton', file: 'src/app.js', line: 1 },
      { name: 'onToggle', file: 'src/app.js', line: 2 },
    ]);
    const tail = readIndexForTail(ws);
    assert.ok(tail, 'has tail text');
    assert.match(tail!, /src\/app\.js:1 — toggleButton/);
    assert.match(tail!, /src\/app\.js:2 — onToggle/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readIndexForTail returns null for empty/missing index', () => {
  const dir = mkdtempSync(join(tmpdir(), 'func-tail2-'));
  try {
    assert.equal(readIndexForTail(join(dir, 'nope')), null);
    assert.equal(readIndexForTail(null), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
