// Skill-loader tool executor (M8, tier-2): load_skill. Extracted from the old
// monolithic tools.ts.

import { getSkillBody, listSkillNames } from '../skills';
import type { ToolResult } from './types';

export function execLoadSkill(workspacePath: string, id: string, input: Record<string, unknown>): ToolResult {
  const name = String(input.name || '').trim();
  if (!name) return { tool_use_id: id, content: 'Error: skill name required', is_error: true };
  const body = getSkillBody(workspacePath || null, name);
  if (body === null) {
    const available = listSkillNames(workspacePath || null);
    return {
      tool_use_id: id,
      content: `Skill "${name}" not found. Available skills: ${available.join(', ') || '(none)'}`,
      is_error: true,
    };
  }
  return { tool_use_id: id, content: `[Skill: ${name}]\n\n${body}` };
}