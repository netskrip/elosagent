import { chromium, Browser, Page, BrowserContext, ConsoleMessage, Request, Response } from 'playwright';

// ── Buffers ────────────────────────────────────────
interface ConsoleEntry {
  type: string;
  text: string;
  time: number;
}

interface NetworkEntry {
  method: string;
  url: string;
  status?: number;
  failed?: boolean;
  errorText?: string;
  time: number;
}

// ── State ──────────────────────────────────────────
let browser: Browser | null = null;
let context: BrowserContext | null = null;
let page: Page | null = null;

const consoleBuffer: ConsoleEntry[] = [];
const networkBuffer: NetworkEntry[] = [];
const MAX_BUFFER = 200;

// ── Launch / attach ────────────────────────────────
export async function ensurePage(): Promise<Page> {
  if (browser && page && !page.isClosed()) return page;

  browser = await chromium.launch({ headless: true });
  context = await browser.newContext();
  page = await context.newPage();

  // ── Capture console ──────────────────────────────
  page.on('console', (msg: ConsoleMessage) => {
    consoleBuffer.push({ type: msg.type(), text: msg.text(), time: Date.now() });
    if (consoleBuffer.length > MAX_BUFFER) consoleBuffer.shift();
  });

  // ── Capture page errors (uncaught exceptions) ────
  page.on('pageerror', (err: Error) => {
    consoleBuffer.push({ type: 'error', text: `Uncaught: ${err.message}`, time: Date.now() });
    if (consoleBuffer.length > MAX_BUFFER) consoleBuffer.shift();
  });

  // ── Capture network responses ────────────────────
  page.on('response', (res: Response) => {
    networkBuffer.push({
      method: res.request().method(),
      url: res.url(),
      status: res.status(),
      time: Date.now(),
    });
    if (networkBuffer.length > MAX_BUFFER) networkBuffer.shift();
  });

  // ── Capture failed requests ──────────────────────
  page.on('requestfailed', (req: Request) => {
    networkBuffer.push({
      method: req.method(),
      url: req.url(),
      failed: true,
      errorText: req.failure()?.errorText || 'unknown',
      time: Date.now(),
    });
    if (networkBuffer.length > MAX_BUFFER) networkBuffer.shift();
  });

  return page;
}

// ── Operations ─────────────────────────────────────
export async function browserOpen(url: string): Promise<string> {
  const p = await ensurePage();
  // Clear buffers on new navigation
  consoleBuffer.length = 0;
  networkBuffer.length = 0;

  try {
    const response = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const title = await p.title();
    const status = response?.status() || 0;

    // Wait a moment for console/network to settle
    await p.waitForTimeout(1000);

    const errors = consoleBuffer.filter(c => c.type === 'error');
    const failedReqs = networkBuffer.filter(n => n.failed || (n.status && n.status >= 400));

    let result = `Opened ${url}\nStatus: ${status}\nTitle: ${title}`;
    if (errors.length > 0) {
      result += `\n\n⚠️ ${errors.length} console error(s):\n` + errors.slice(0, 10).map(e => `  - ${e.text}`).join('\n');
    }
    if (failedReqs.length > 0) {
      result += `\n\n⚠️ ${failedReqs.length} failed request(s):\n` + failedReqs.slice(0, 10).map(n =>
        `  - ${n.method} ${n.url} → ${n.failed ? n.errorText : n.status}`
      ).join('\n');
    }
    if (errors.length === 0 && failedReqs.length === 0) {
      result += '\n\n✅ No console errors or failed requests.';
    }
    return result;
  } catch (err: any) {
    return `Failed to open ${url}: ${err.message}`;
  }
}

export async function browserFind(selector: string): Promise<string> {
  const p = await ensurePage();
  try {
    const elements = await p.$$(selector);
    if (elements.length === 0) {
      // Try as text
      const byText = p.getByText(selector);
      const count = await byText.count();
      if (count > 0) {
        const texts: string[] = [];
        for (let i = 0; i < Math.min(count, 10); i++) {
          texts.push(await byText.nth(i).innerText().catch(() => ''));
        }
        return `Found ${count} element(s) with text "${selector}":\n` + texts.map((t, i) => `  [${i}] ${t.slice(0, 100)}`).join('\n');
      }
      return `No elements found for selector "${selector}"`;
    }

    const infos: string[] = [];
    for (let i = 0; i < Math.min(elements.length, 15); i++) {
      const el = elements[i];
      const tag = await el.evaluate(e => e.tagName.toLowerCase()).catch(() => '?');
      const text = (await el.innerText().catch(() => '')).slice(0, 60);
      const visible = await el.isVisible().catch(() => false);
      infos.push(`  [${i}] <${tag}> ${visible ? '' : '(hidden) '}${text}`);
    }
    return `Found ${elements.length} element(s) for "${selector}":\n` + infos.join('\n');
  } catch (err: any) {
    return `Error finding "${selector}": ${err.message}`;
  }
}

export async function browserClick(selector: string): Promise<string> {
  const p = await ensurePage();
  try {
    await p.click(selector, { timeout: 5000 });
    await p.waitForTimeout(500);
    return `Clicked "${selector}". Current URL: ${p.url()}`;
  } catch (err: any) {
    // Try by text
    try {
      await p.getByText(selector).first().click({ timeout: 5000 });
      await p.waitForTimeout(500);
      return `Clicked element with text "${selector}". Current URL: ${p.url()}`;
    } catch {
      return `Failed to click "${selector}": ${err.message}`;
    }
  }
}

export async function browserType(selector: string, text: string): Promise<string> {
  const p = await ensurePage();
  try {
    await p.fill(selector, text, { timeout: 5000 });
    return `Typed "${text}" into "${selector}"`;
  } catch (err: any) {
    return `Failed to type into "${selector}": ${err.message}`;
  }
}

export async function browserConsole(filter?: string): Promise<string> {
  let entries = consoleBuffer;
  if (filter === 'error') entries = entries.filter(c => c.type === 'error' || c.type === 'warning');
  if (entries.length === 0) return 'No console messages.';
  return entries.slice(-50).map(c => `[${c.type}] ${c.text}`).join('\n');
}

export async function browserNetwork(filter?: string): Promise<string> {
  let entries = networkBuffer;
  if (filter === 'failed') entries = entries.filter(n => n.failed || (n.status && n.status >= 400));
  if (entries.length === 0) return filter === 'failed' ? 'No failed requests.' : 'No network activity.';
  return entries.slice(-50).map(n =>
    `${n.method} ${n.url} → ${n.failed ? `FAILED (${n.errorText})` : n.status}`
  ).join('\n');
}

export async function browserCookies(): Promise<string> {
  const p = await ensurePage();
  try {
    const cookies = await context!.cookies();
    const storage = await p.evaluate(() => {
      const ls: Record<string, string> = {};
      const ss: Record<string, string> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) ls[k] = localStorage.getItem(k) || '';
      }
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k) ss[k] = sessionStorage.getItem(k) || '';
      }
      return { localStorage: ls, sessionStorage: ss };
    });

    let result = '── Cookies ──\n';
    result += cookies.length > 0
      ? cookies.map(c => `${c.name}=${c.value.slice(0, 50)} (${c.domain})`).join('\n')
      : '(none)';
    result += '\n\n── localStorage ──\n';
    result += Object.keys(storage.localStorage).length > 0
      ? Object.entries(storage.localStorage).map(([k, v]) => `${k}=${String(v).slice(0, 50)}`).join('\n')
      : '(none)';
    result += '\n\n── sessionStorage ──\n';
    result += Object.keys(storage.sessionStorage).length > 0
      ? Object.entries(storage.sessionStorage).map(([k, v]) => `${k}=${String(v).slice(0, 50)}`).join('\n')
      : '(none)';
    return result;
  } catch (err: any) {
    return `Error reading cookies/storage: ${err.message}`;
  }
}

export async function browserGetText(): Promise<string> {
  const p = await ensurePage();
  try {
    const text = await p.evaluate(() => document.body.innerText);
    return text.slice(0, 5000) + (text.length > 5000 ? '\n... (truncated)' : '');
  } catch (err: any) {
    return `Error getting page text: ${err.message}`;
  }
}

export async function browserEval(code: string): Promise<string> {
  const p = await ensurePage();
  try {
    const result = await p.evaluate(code);
    return `Result: ${JSON.stringify(result, null, 2).slice(0, 3000)}`;
  } catch (err: any) {
    return `Eval error: ${err.message}`;
  }
}

export async function browserClose(): Promise<string> {
  if (browser) {
    await browser.close();
    browser = null;
    context = null;
    page = null;
    consoleBuffer.length = 0;
    networkBuffer.length = 0;
    return 'Browser closed.';
  }
  return 'No browser open.';
}
