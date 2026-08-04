// Chat/tools/resume persistence helpers.
// Extracted from the old monolithic index.ts. These are workspace-scoped JSON
// files under .webide/chat/ (skipped entirely for GitHub workspaces, which
// have no local path and keep conversation in memory).

import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'fs';
import { join, dirname } from 'path';
import { repairConversation } from './agent';

// GitHub workspaces have NO local path ("owner/repo @ branch") — chat/tools
// persistence is skipped for them (conversation is kept in memory for the
// session, staging lives in ~/.elosagent/staging).
function isGithubWsPath(ws: string | null): boolean {
  if (!ws) return false;
  return /^[^/@\s]+\/[^/@\s]+\s*@\s*/.test(ws.trim());
}

function chatFilePathFor(ws: string | null): string {
  if (!ws || isGithubWsPath(ws)) return '';
  return join(ws, '.webide', 'chat', 'conversation.json');
}

export function saveConversation(conv: any[], ws?: string | null): void {
  const filePath = chatFilePathFor(ws || null);
  if (!filePath) return;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(conv, null, 2), 'utf-8');
  } catch { /* non-fatal */ }
}

// ── Tools persistence ──────────────────────────────
function toolsFilePathFor(ws: string | null): string {
  if (!ws || isGithubWsPath(ws)) return '';
  return join(ws, '.webide', 'chat', 'tools.json');
}

export function saveToolsHistory(tools: any[], ws: string | null): void {
  const filePath = toolsFilePathFor(ws);
  if (!filePath || tools.length === 0) return;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(tools, null, 2), 'utf-8');
  } catch { /* non-fatal */ }
}

export function loadToolsHistory(ws: string | null): any[] {
  const filePath = toolsFilePathFor(ws);
  if (!filePath) return [];
  try {
    if (!existsSync(filePath)) return [];
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch { return []; }
}

export function loadConversationFor(ws: string | null): any[] {
  const filePath = chatFilePathFor(ws);
  if (!filePath) return [];
  try {
    if (!existsSync(filePath)) return [];
    const raw = readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch { return []; }
}

// ── Resume state (interrupted agent) ────────────────
// When the connection drops mid-turn we PAUSE the agent (abort) but keep the
// conversation + the interrupted user request on disk, so a reconnect can offer
// "Lanjutkan" and resume from exactly where it stopped — no re-explaining.
// Storage mirrors the conversation file: .webide/chat/resume.json (GitHub ws
// are skipped — same as chat persistence).
function resumeFilePathFor(ws: string | null): string {
  if (!ws || isGithubWsPath(ws)) return '';
  return join(ws, '.webide', 'chat', 'resume.json');
}

export function saveResumeState(ws: string | null, conv: any[]): void {
  const filePath = resumeFilePathFor(ws);
  if (!filePath) return;
  try {
    // Repair first so the saved conversation is a valid resume point.
    repairConversation(conv as any[]);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(conv, null, 2), 'utf-8');
  } catch { /* non-fatal */ }
}

export function loadResumeState(ws: string | null): { conv: any[]; hasResume: boolean } {
  const filePath = resumeFilePathFor(ws);
  if (!filePath) return { conv: [], hasResume: false };
  try {
    if (!existsSync(filePath)) return { conv: [], hasResume: false };
    const conv = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (!Array.isArray(conv) || conv.length === 0) return { conv: [], hasResume: false };
    repairConversation(conv as any[]);
    return { conv: conv.length > 0 ? conv : [], hasResume: conv.length > 0 };
  } catch { return { conv: [], hasResume: false }; }
}

export function clearResumeState(ws: string | null): void {
  const filePath = resumeFilePathFor(ws);
  if (!filePath) return;
  try { unlinkSync(filePath); } catch { /* non-fatal */ }
}
