// Browser tool executors (M5): thin wrappers over the Playwright manager in
// ../browser.ts. Extracted from the old monolithic tools.ts — the engine itself
// already lived separately, so these are one-line bridges.

import {
  browserOpen, browserFind, browserClick, browserType, browserConsole,
  browserNetwork, browserCookies, browserGetText, browserEval, browserClose,
} from '../browser';
import type { ToolResult } from './types';

export async function execBrowserOpen(id: string, input: Record<string, unknown>): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserOpen(input.url as string) };
}
export async function execBrowserFind(id: string, input: Record<string, unknown>): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserFind(input.selector as string) };
}
export async function execBrowserClick(id: string, input: Record<string, unknown>): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserClick(input.selector as string) };
}
export async function execBrowserType(id: string, input: Record<string, unknown>): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserType(input.selector as string, input.text as string) };
}
export async function execBrowserConsole(id: string, input: Record<string, unknown>): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserConsole(input.filter as string) };
}
export async function execBrowserNetwork(id: string, input: Record<string, unknown>): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserNetwork(input.filter as string) };
}
export async function execBrowserCookies(id: string): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserCookies() };
}
export async function execBrowserGetText(id: string): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserGetText() };
}
export async function execBrowserEval(id: string, input: Record<string, unknown>): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserEval(input.code as string) };
}
export async function execBrowserClose(id: string): Promise<ToolResult> {
  return { tool_use_id: id, content: await browserClose() };
}