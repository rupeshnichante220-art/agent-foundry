// Search/replace edits: the model changes an EXISTING file by quoting a small unique piece of it and
// giving the replacement, instead of re-typing the whole file. On a slow model that is the difference
// between 100 tokens and 4000, and it cannot silently drop code the model never saw.
//
// Model reply shape:
//   { "files": [{path, content}],            // NEW files, or small files rewritten completely
//     "edits": [{path, search, replace}],    // changes to EXISTING files; search must match exactly once
//     "notes": "..." }

export const MAX_FILES = 12;
export const MAX_EDITS = 40;

const count = (hay, needle) => {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
};

// Try the search text as given, then tolerant variants (CRLF files, blank lines around the quote).
function locate(base, search) {
  const variants = [search];
  const trimmed = search.replace(/^\s*\n/, '').replace(/\n\s*$/, '');
  if (trimmed !== search && trimmed) variants.push(trimmed);
  if (base.includes('\r\n')) for (const v of [...variants]) variants.push(v.replace(/\r?\n/g, '\r\n'));
  for (const v of variants) {
    const n = count(base, v);
    if (n > 0) return { text: v, n };
  }
  return { text: search, n: 0 };
}

export function applyEdit(base, edit) {
  const { text, n } = locate(base, edit.search);
  if (n === 0) {
    const first = edit.search.split('\n').find((l) => l.trim()) || edit.search;
    return { error: `the "search" text was not found (it must be copied EXACTLY from CURRENT FILES, including indentation). It started with: ${JSON.stringify(first.slice(0, 80))}` };
  }
  if (n > 1) return { error: `the "search" text matches ${n} places; include more surrounding lines so it matches exactly once` };
  let rep = edit.replace;
  if (text.includes('\r\n') && !rep.includes('\r\n')) rep = rep.replace(/\n/g, '\r\n');
  const at = base.indexOf(text);
  return { content: base.slice(0, at) + rep + base.slice(at + text.length) };
}

// Turn a model reply into complete files {path, content}, or return {error} describing what to fix.
//   ws: Workspace (read current content), truncated: Set of paths the model only saw partly
export function resolveChanges(ws, out, { truncated = new Set(), allowEmpty = false } = {}) {
  const files = out?.files ?? [];
  const edits = out?.edits ?? [];
  if (!Array.isArray(files) || !Array.isArray(edits)) return { error: '"files" and "edits" must be arrays' };
  if (files.length > MAX_FILES) return { error: `too many files (max ${MAX_FILES})` };
  if (edits.length > MAX_EDITS) return { error: `too many edits (max ${MAX_EDITS})` };
  const result = new Map();
  for (const f of files) {
    if (typeof f?.path !== 'string' || !f.path) return { error: 'every entry in "files" needs a string "path"' };
    if (typeof f.content !== 'string') return { error: `file ${f.path} needs a string "content" with the FULL file text` };
    if (truncated.has(f.path) && ws.read(f.path) !== null) {
      return { error: `${f.path} is a large existing file that you only saw partly, so you cannot rewrite it whole. Change it with "edits" instead` };
    }
    result.set(f.path, f.content);
  }
  for (const [i, e] of edits.entries()) {
    if (typeof e?.path !== 'string' || !e.path) return { error: `edit ${i + 1} needs a string "path"` };
    if (typeof e.search !== 'string' || !e.search.trim()) return { error: `edit ${i + 1} (${e.path}) needs a non-empty "search" string` };
    if (typeof e.replace !== 'string') return { error: `edit ${i + 1} (${e.path}) needs a string "replace" (use "" to delete the text)` };
    const base = result.has(e.path) ? result.get(e.path) : ws.read(e.path);
    if (base === null || base === undefined) return { error: `edit ${i + 1}: ${e.path} does not exist; create new files with "files", not "edits"` };
    const r = applyEdit(base, e);
    if (r.error) return { error: `edit ${i + 1} (${e.path}): ${r.error}` };
    result.set(e.path, r.content);
  }
  const changed = [];
  for (const [p, content] of result) if (ws.read(p) !== content) changed.push({ path: p, content });
  if (!changed.length && !allowEmpty) return { error: 'your reply changes nothing; return "files" and/or "edits"' };
  return { files: changed };
}
