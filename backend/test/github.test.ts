import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLfsPatterns, matchesLfs, parseLfsPatterns } from '../src/github';

test('matchesLfs follows common git-attributes path semantics', () => {
  assert.equal(matchesLfs('assets/x.psd', '*.psd'), true);
  assert.equal(matchesLfs('assets/x.psd', '/*.psd'), false);
  assert.equal(matchesLfs('x.psd', '/*.psd'), true);
  assert.equal(matchesLfs('media/deep/x.bin', 'media/**/x.bin'), true);
  assert.equal(matchesLfs('media/x.bin', 'media/**/x.bin'), true);
  assert.equal(matchesLfs('media/deep/x.bin', 'media/*/x.bin'), true);
  assert.equal(matchesLfs('media/a/b/x.bin', 'media/*/x.bin'), false);
  assert.equal(matchesLfs('img/file1.png', 'img/file?.png'), true);
  assert.equal(matchesLfs('img/file12.png', 'img/file?.png'), false);
  assert.equal(matchesLfs('art/x.psd', '[xy].psd'), true);
  assert.equal(matchesLfs('art/z.psd', '[xy].psd'), false);
});

test('ordered LFS attributes allow later filter rules to cancel a pattern', () => {
  const content = [
    '*.psd filter=lfs diff=lfs merge=lfs',
    '*.zip filter=lfs',
    '*.psd -filter',
    '*.zip filter=!lfs',
    '*.bin filter=lfs',
  ].join('\n');
  assert.deepEqual(parseLfsPatterns(content), ['*.bin']);
});

test('detectLfsPatterns reads and parses .gitattributes', async () => {
  const calls: string[] = [];
  const patterns = await detectLfsPatterns('owner', 'repo', 'main', async (_owner, _repo, _branch, path) => {
    calls.push(path);
    return { content: '*.dat filter=lfs\n*.dat -filter\n*.psd filter=lfs', encoding: 'utf-8', blobSha: 'b', commitSha: 'c' };
  });
  assert.deepEqual(calls, ['.gitattributes']);
  assert.deepEqual(patterns, ['*.psd']);
});
