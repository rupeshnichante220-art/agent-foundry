// Single gateway to the model. Responsibilities:
//  - talk to ANY OpenAI-compatible endpoint (model = config value)
//  - refuse frontier/proprietary providers (event rule: open models only at runtime)
//  - retry with backoff, per-call timeout, token + cost accounting, run budget
//  - JSON mode with validation and self-correcting retries (open models are sloppy)

const FRONTIER_HOSTS = ['api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com', 'api.x.ai']; // scan-allow
const FRONTIER_MODEL_RE = /(claude|\bopus\b|sonnet|haiku|gemini|gpt-?[345]|\bo[134]-)/i; // scan-allow

export class FatalError extends Error {} // stops the run: retrying cannot help
export class BudgetError extends FatalError {}
export class GuardError extends FatalError {}

export function assertAllowed(baseUrl, model) {
  let host = '';
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    throw new GuardError(`Invalid llm.baseUrl: ${baseUrl}`);
  }
  if (FRONTIER_HOSTS.includes(host)) throw new GuardError(`Frontier provider blocked: ${host}`);
  if (FRONTIER_MODEL_RE.test(model || '')) throw new GuardError(`Frontier model blocked: ${model}`);
  if (!model || model === 'CHANGE_ME') throw new GuardError('llm.model is not configured (set FACTORY_MODEL)');
}

export function extractJson(text) {
  let s = String(text ?? '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = s.search(/[{[]/);
  if (start < 0) throw new Error('no JSON found in reply');
  const open = s[start];
  const close = open === '{' ? '}' : ']';
  const end = s.lastIndexOf(close);
  if (end <= start) throw new Error('unterminated JSON in reply');
  const body = s.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    return JSON.parse(body.replace(/,\s*([}\]])/g, '$1'));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class LLM {
  constructor({ config, log, state }) {
    this.cfg = config.llm;
    this.budgets = config.budgets;
    this.log = log;
    this.state = state;
  }

  modelFor(cheap) {
    return cheap && this.cfg.cheapModel ? this.cfg.cheapModel : this.cfg.model;
  }

  async chat({ role, system, user, cheap = false }) {
    const model = this.modelFor(cheap);
    assertAllowed(this.cfg.baseUrl, model);
    const u = this.state.usage;
    if (u.totalTokens >= this.budgets.maxTotalTokens) {
      throw new BudgetError(`token budget exhausted (${u.totalTokens}/${this.budgets.maxTotalTokens})`);
    }
    const body = {
      model,
      temperature: this.cfg.temperature,
      max_tokens: this.cfg.maxOutputTokens,
      messages: [
        { role: 'system', content: `ROLE: ${role}\n${system}` },
        { role: 'user', content: user },
      ],
    };
    const key = process.env[this.cfg.apiKeyEnv] || 'none';
    const url = this.cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    let lastErr;
    for (let attempt = 1; attempt <= this.cfg.retries + 1; attempt++) {
      const t0 = Date.now();
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.cfg.timeoutMs),
        });
        if (res.status === 429 || res.status >= 500) {
          const ra = Number(res.headers.get('retry-after'));
          throw Object.assign(new Error(`HTTP ${res.status}`), { waitMs: ra > 0 ? Math.min(60000, ra * 1000) : 0 });
        }
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`), { fatal: true });
        const j = await res.json();
        const text = j.choices?.[0]?.message?.content ?? '';
        const pt = j.usage?.prompt_tokens ?? Math.ceil((system.length + user.length) / 4);
        const ct = j.usage?.completion_tokens ?? Math.ceil(text.length / 4);
        u.promptTokens += pt;
        u.completionTokens += ct;
        u.totalTokens += pt + ct;
        u.calls += 1;
        u.cost += ((pt + ct) / 1000) * (this.cfg.pricePer1kTokens || 0);
        u.byModel ||= {};
        const bm = (u.byModel[model] ||= { input: 0, output: 0 });
        bm.input += pt;
        bm.output += ct;
        this.log.call(u.calls, role, { model, system, user, response: text, tokens: { input: pt, output: ct } });
        this.log.event('llm_call', { role, model, tokens: pt + ct, ms: Date.now() - t0 });
        return text;
      } catch (e) {
        lastErr = e;
        this.log.event('llm_error', { role, attempt, error: e.message });
        if (e.fatal || attempt > this.cfg.retries) break;
        // a shared GPU that is restarting or busy (502/503/504) needs 10-20 s, not half a second
        const gpuWait = /HTTP 50[234]/.test(e.message) ? (this.cfg.serverErrorWaitMs ?? 15000) : 0;
        await sleep(e.waitMs || gpuWait || Math.min(8000, 500 * 2 ** (attempt - 1)));
      }
    }
    throw new Error(`LLM call failed for ${role}: ${lastErr?.message}`);
  }

  // Ask for JSON, validate it, and feed validation errors back to the model.
  async json({ role, system, user, validate = () => null, cheap = false, tries = 3 }) {
    let prompt = user;
    let lastProblem = '';
    for (let i = 1; i <= tries; i++) {
      const text = await this.chat({ role, system, user: prompt, cheap });
      try {
        const parsed = extractJson(text);
        const problem = validate(parsed);
        if (!problem) return parsed;
        lastProblem = problem;
      } catch (e) {
        lastProblem = e.message;
      }
      this.log.event('llm_invalid_output', { role, attempt: i, problem: lastProblem });
      const cutOff = /unterminated|unexpected end|end of json/i.test(lastProblem);
      prompt = cutOff
        ? `${user}\n\nYour previous reply was CUT OFF because it was too long, so the JSON was incomplete. Reply again with a much SHORTER answer: only the files and edits for the most important part of the work, at most about 200 lines of code in total, small files, prefer search/replace edits over whole files, no long comments. Reply with ONLY one valid JSON object.`
        : `${user}\n\nYour previous reply was rejected: ${lastProblem}\nReply with ONLY one valid JSON object, no prose, no markdown fences.`;
    }
    throw new Error(`${role} returned invalid JSON ${tries} times: ${lastProblem}`);
  }
}
