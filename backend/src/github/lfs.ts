// Git LFS attribute detection (E16) — pure, unit-tested, no shared state.
// Split out of github.ts so the matching rules can be tested in isolation and
// reused without pulling in the whole GitHub client library.

// ── Git LFS attributes (E16) ───────────────────────
/** Parse ordered .gitattributes rules into the patterns currently marked LFS. */
export function parseLfsPatterns(content: string): string[] | null {
  const state = new Map<string, boolean>();
  for (const line of content.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#')) continue;
    const [pattern, ...attributes] = clean.split(/\s+/);
    // Attribute rules are ordered. For the same pattern, the last filter
    // assignment wins; unrelated attributes leave the previous value intact.
    for (const attribute of attributes) {
      if (attribute === 'filter=lfs') state.set(pattern, true);
      else if (attribute === '-filter' || attribute === '!filter' || attribute === 'filter=!lfs' ||
        (attribute.startsWith('filter=') && attribute !== 'filter=lfs')) state.set(pattern, false);
    }
  }
  const patterns = [...state].filter(([, enabled]) => enabled).map(([pattern]) => pattern);
  return patterns.length ? patterns : null;
}

function globToAttributesRegex(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        while (glob[i + 1] === '*') i++;
        // A **/ segment may match zero or more complete directories.
        if (glob[i + 1] === '/') { i++; out += '(?:.*/)?'; }
        else out += '.*';
      } else out += '[^/]*';
    } else if (char === '?') out += '[^/]';
    else if (char === '[') {
      const close = glob.indexOf(']', i + 1);
      if (close < 0) out += '\\[';
      else {
        let cls = glob.slice(i + 1, close);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        out += '[' + cls.replace(/\\/g, '\\\\') + ']';
        i = close;
      }
    } else out += char.replace(/[.\+^${}()|\\]/g, '\\$&');
  }
  return out;
}

/** Match common Git attributes path patterns against a repository-relative path. */
export function matchesLfs(path: string, pattern: string): boolean {
  const target = path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
  let glob = pattern.trim().replace(/\\/g, '/');
  if (!glob || glob.startsWith('#') || glob.startsWith('!') || glob.endsWith('/')) return false;
  const anchored = glob.startsWith('/');
  if (anchored) glob = glob.slice(1);
  try {
    const source = globToAttributesRegex(glob);
    // Per gitattributes, a slash makes the pattern relative to the attributes
    // file (root here); without a slash, it matches a basename at any depth.
    return new RegExp(anchored || glob.includes('/') ? `^${source}$` : `(?:^|/)${source}$`).test(target);
  } catch { return false; }
}

/**
 * Return .gitattributes patterns whose final filter state is lfs.
 * `loadFile` is injected so the pure matching logic stays free of the GitHub
 * client; github/index.ts wires the real readRepoFile as the default.
 */
export async function detectLfsPatterns(
  owner: string,
  repo: string,
  branch: string,
  loadFile: (owner: string, repo: string, branch: string, path: string) => Promise<{ content: string }>,
): Promise<string[] | null> {
  let content: string;
  try { content = (await loadFile(owner, repo, branch, '.gitattributes')).content; }
  catch (err: any) {
    if (err?.status === 404 || /not found/i.test(err?.message || '')) return null;
    throw err;
  }
  return parseLfsPatterns(content);
}