import { spawnSync } from 'node:child_process';

// Everything the factory needs from GitHub: clone a private repo, push to the
// default branch, and read issues (new stories arriving during the run).
// Auth is a token from the environment, passed as a one-shot header: it is never
// written into the remote URL, the git config, a log or a commit.

export function parseGithub(url) {
  const m = /github\.com[:/]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url || '');
  return m ? { owner: m[1], name: m[2] } : null;
}

export function repoName(url) {
  return (parseGithub(url)?.name || String(url).split(/[\\/]/).filter(Boolean).pop() || 'repo').replace(/\.git$/, '');
}

const authArgs = (url, token) =>
  token && /^https:\/\/github\.com\//.test(url || '')
    ? ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`]
    : [];

const scrub = (text, token) => {
  let t = String(text || '');
  if (token) t = t.split(token).join('***').split(Buffer.from(`x-access-token:${token}`).toString('base64')).join('***');
  return t.trim();
};

function git(cwd, args, url, token) {
  const r = spawnSync('git', [...authArgs(url, token), ...args], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return { ok: r.status === 0, out: scrub((r.stdout || '') + (r.stderr || ''), token) };
}

export function clone(url, dest, token) {
  const r = git(process.cwd(), ['clone', '-q', url, dest], url, token);
  return { ok: r.ok, error: r.ok ? '' : r.out };
}

export function currentBranch(repo) {
  return git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).out;
}

export function hasRemote(repo) {
  return git(repo, ['remote', 'get-url', 'origin']).ok;
}

// Push HEAD to the branch; if the remote moved, rebase once and retry.
export function push(repo, branch, token) {
  const url = git(repo, ['remote', 'get-url', 'origin']).out;
  let r = git(repo, ['push', 'origin', `HEAD:${branch}`], url, token);
  if (r.ok) return { ok: true, out: r.out };
  const pull = git(repo, ['pull', '--rebase', 'origin', branch], url, token);
  if (!pull.ok) {
    git(repo, ['rebase', '--abort']);
    return { ok: false, out: `push rejected and rebase failed: ${pull.out}` };
  }
  r = git(repo, ['push', 'origin', `HEAD:${branch}`], url, token);
  return { ok: r.ok, out: r.out };
}

export async function listIssues({ owner, name, token, apiBase = 'https://api.github.com' }) {
  const res = await fetch(`${apiBase.replace(/\/+$/, '')}/repos/${owner}/${name}/issues?state=open&per_page=50&sort=created&direction=asc`, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'software-factory',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`GitHub issues HTTP ${res.status}`);
  const list = await res.json();
  return list
    .filter((i) => !i.pull_request)
    .map((i) => ({ number: i.number, title: String(i.title || ''), body: String(i.body || ''), createdAt: i.created_at }));
}
