import test from 'node:test';
import assert from 'node:assert/strict';
import { repairConversation } from '../src/agent';

test('repairConversation preserves multimodal content and null assistant content', () => {
  const multimodal = [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,x' } }];
  const conversation: any[] = [
    { role: 'user', content: multimodal },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call-1', content: 'ok' },
  ];
  repairConversation(conversation);
  assert.strictEqual(conversation[0].content, multimodal);
  assert.equal(conversation[1].content, null);
  assert.equal(conversation[2].content, 'ok');
});

test('repairConversation drops orphan tools and incomplete tool-call batches', () => {
  const conversation: any[] = [
    { role: 'tool', tool_call_id: 'orphan', content: 'bad' },
    { role: 'assistant', content: null, tool_calls: [
      { id: 'a', type: 'function', function: { name: 'one', arguments: '{}' } },
      { id: 'b', type: 'function', function: { name: 'two', arguments: '{}' } },
    ] },
    { role: 'tool', tool_call_id: 'a', content: 'partial' },
    { role: 'user', content: 'still valid' },
  ];
  repairConversation(conversation);
  assert.deepEqual(conversation, [{ role: 'user', content: 'still valid' }]);
});
