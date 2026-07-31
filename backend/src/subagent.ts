import { getClient } from './provider';
import { toolDefinitions, executeTool, ToolResult } from './tools';

type Message = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
};

const SUBAGENT_PROMPT = `You are a focused sub-agent spawned to complete ONE specific task.

You have file, search, and shell tools. Work autonomously to complete the task.

IMPORTANT:
- Focus ONLY on the assigned task. Do not do extra work.
- When done, provide a CONCISE summary (max 200 words) of what you found/did.
- Your summary is the ONLY thing returned to the main agent, so make it complete but brief.
- Do not spawn other sub-agents.

Use relative paths for file operations.`;

// Tools available to subagents (exclude spawn_subagent to prevent recursion)
const subagentTools = toolDefinitions.filter(t => t.function.name !== 'spawn_subagent');

/**
 * Run a focused task in an isolated context.
 * Explores extensively but returns only a condensed summary.
 */
export async function runSubagent(
  task: string,
  workspacePath: string | null,
  model: string,
  onProgress?: (msg: string) => void,
): Promise<string> {
  const client = getClient();
  const conversation: Message[] = [
    { role: 'user', content: task },
  ];

  let loopCount = 0;
  const MAX_LOOPS = 15;

  try {
    while (loopCount < MAX_LOOPS) {
      loopCount++;

      const messages: Message[] = [
        { role: 'system', content: SUBAGENT_PROMPT },
        ...conversation,
      ];

      const stream = await client.chat.completions.create({
        model,
        messages: messages as any,
        tools: subagentTools,
        stream: true,
        max_tokens: 4096,
      });

      let fullText = '';
      const toolCallAccumulators: Map<number, { id: string; name: string; args: string }> = new Map();

      for await (const chunk of stream) {
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) fullText += delta.content;
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const index = tc.index;
            let acc = toolCallAccumulators.get(index);
            if (!acc) { acc = { id: tc.id || '', name: '', args: '' }; toolCallAccumulators.set(index, acc); }
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name += tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
          }
        }
      }

      const toolCalls = Array.from(toolCallAccumulators.values()).filter(tc => tc.name);

      if (toolCalls.length === 0) {
        // Subagent done — return its summary
        return fullText || '(subagent completed with no summary)';
      }

      conversation.push({
        role: 'assistant',
        content: fullText || null as any,
        tool_calls: toolCalls.map(tc => ({
          id: tc.id, type: 'function' as const,
          function: { name: tc.name, arguments: tc.args },
        })),
      });

      const toolResults: ToolResult[] = [];
      for (const tc of toolCalls) {
        let parsedInput: Record<string, unknown> = {};
        try { parsedInput = JSON.parse(tc.args); } catch { parsedInput = {}; }
        onProgress?.(`subagent: ${tc.name}`);
        const result = await executeTool(workspacePath || '', { id: tc.id, name: tc.name, input: parsedInput });
        toolResults.push(result);
      }

      for (const r of toolResults) {
        conversation.push({ role: 'tool', content: r.content, tool_call_id: r.tool_use_id });
      }
    }

    return '(subagent reached max iterations — partial result)';
  } catch (err: any) {
    return `Subagent error: ${err.message || String(err)}`;
  }
}
