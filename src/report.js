import fs from 'node:fs';
import path from 'node:path';

// Factory Floor reporting: three message kinds sent to POST <server>/v1/events with
// "Authorization: Bearer <team token>":
//   stages     once at the start (our own step names, in order)
//   heartbeat  every 60 seconds
//   done       at the end (compulsory)
// status is one of: working | blocked | waiting_on_human | done.
// A failed report is logged and queued, never thrown: it must not stop the factory.
//
// Message shapes follow the official reporting guide: type "pipeline" (stages), "heartbeat", "done".
// Limits: 30 messages a minute, body <= 32 KB, stage must be one of the stages sent, "now" <= 200 chars.
export const STAGES = ['setup', 'explore', 'baseline', 'plan', 'build', 'verify', 'docs', 'done'];

export class Reporter {
  constructor({ config, state, log, runDir }) {
    this.cfg = config.report;
    this.state = state;
    this.log = log;
    this.runDir = runDir;
    this.timer = null;
    this.pending = new Set();
    this.finished = false;
  }

  endpoint() {
    const u = (this.cfg.url || '').replace(/\/+$/, '');
    if (!u) return '';
    return /\/v1\/events$/.test(u) ? u : `${u}/v1/events`;
  }

  tests() {
    const t = this.state.tests?.current;
    return { passed: t?.passed ?? 0, failed: t?.failed ?? 0 };
  }

  usage() {
    const by = this.state.usage?.byModel || {};
    return {
      llm_calls: this.state.usage?.calls ?? 0,
      by_model: Object.entries(by).map(([model, v]) => ({ model, input_tokens: v.input, output_tokens: v.output })),
    };
  }

  heartbeat() {
    const s = this.state;
    return {
      type: 'heartbeat',
      stage: s.stage,
      status: s.status || 'working',
      now: String(s.now || '').slice(0, 200),
      progress: { done: s.tasks.filter((t) => t.status === 'done').length, total: s.tasks.length },
      agents_active: s.status === 'working' ? 1 : 0,
      tests: this.tests(),
      human_interventions: this.log.humanCount(),
      usage: this.usage(),
      ...(this.links() ? { links: this.links() } : {}),
    };
  }

  links() {
    const u = this.state.remote?.url;
    return u ? { repo: u.replace(/\.git$/, '').replace(/\/\/[^/@]*@/, '//') } : null;
  }

  stagesMessage() {
    return { type: 'pipeline', stages: STAGES, stage: this.state.stage || STAGES[0] };
  }

  doneMessage() {
    const s = this.state;
    const t = this.tests();
    const message = `${s.outcome || 'finished'}: ${s.tasks.filter((x) => x.status === 'done').length}/${s.tasks.length} tasks, ${t.passed} tests passing${t.failed ? `, ${t.failed} failing` : ''}`;
    return { ...this.heartbeat(), type: 'done', status: 'done', stage: 'done', message: message.slice(0, 200) };
  }

  // richer local view for the monitor (never sent)
  local() {
    const s = this.state;
    const total = s.tasks.length;
    const finished = s.tasks.filter((t) => ['done', 'blocked', 'skipped'].includes(t.status)).length;
    return {
      ...this.heartbeat(),
      runId: s.runId,
      outcome: s.outcome,
      percentComplete: s.stage === 'done' ? 100 : total ? Math.min(99, Math.round(15 + (85 * finished) / total)) : 5,
      tasks: s.tasks.map((t) => ({ id: t.id, title: t.title, status: t.status })),
      commits: s.commits.length,
      totalTokens: s.usage.totalTokens,
      totalCost: Number((s.usage.cost || 0).toFixed(4)),
      elapsedSeconds: Math.round((Date.now() - Date.parse(s.startedAt)) / 1000),
      updatedAt: new Date().toISOString(),
    };
  }

  send(msg) {
    // 30 messages a minute per team: drop routine heartbeats that come too fast; pipeline and done always go
    const now = Date.now();
    if (msg.type === 'heartbeat' && (now - (this.lastSent || 0) < 1500 || this.queue_?.length)) {
      // too soon: queue it (newest wins only among identical stage+status) and drain one every ~1.6 s,
      // so a status change such as waiting_on_human is never lost
      if (this.finished) return Promise.resolve(false);
      this.queue_ = this.queue_ || [];
      const last = this.queue_[this.queue_.length - 1];
      if (last && last.stage === msg.stage && last.status === msg.status) this.queue_[this.queue_.length - 1] = msg;
      else this.queue_.push(msg);
      if (this.queue_.length > 6) this.queue_.splice(0, this.queue_.length - 6);
      this.drain();
      return Promise.resolve(false);
    }
    return this.dispatch(msg);
  }

  dispatch(msg) {
    this.lastSent = Date.now();
    const p = this.sendNow(msg);
    this.pending.add(p);
    p.finally(() => this.pending.delete(p));
    return p;
  }

  drain() {
    if (this.trailing) return;
    this.trailing = setTimeout(() => {
      this.trailing = null;
      const next = (this.queue_ || []).shift();
      if (next && !this.finished) this.dispatch(next);
      if (this.queue_?.length && !this.finished) this.drain();
    }, Math.max(100, 1600 - (Date.now() - (this.lastSent || 0))));
    this.trailing.unref?.();
  }

  // one HTTP attempt; never throws. Logs every outcome.
  async post(msg) {
    const url = this.endpoint();
    try {
      const token = process.env[this.cfg.tokenEnv || 'FACTORY_TEAM_TOKEN'] || '';
      // pipeline and done matter most (stages unlock everything, done sets the finish time): give them longer
      const timeout = msg.type === 'heartbeat' ? this.cfg.timeoutMs : Math.max(this.cfg.timeoutMs, 15000);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(msg),
        signal: AbortSignal.timeout(timeout),
      });
      let problems;
      if (res.status === 400) problems = (await res.text().catch(() => '')).slice(0, 300);
      this.log.event('report_sent', { kind: msg.type, ok: res.ok, status: res.status, ...(problems ? { problems } : {}) });
      return { ok: res.ok, status: res.status, problems };
    } catch (e) {
      this.log.event('report_failed', { kind: msg.type, error: e.message });
      return { ok: false, status: 0, error: e.message };
    }
  }

  // The server rejects everything until it has the stage list. If the first pipeline message was lost
  // (timeout, 5xx), send it again before anything else; concurrent callers share one attempt.
  ensurePipeline() {
    if (this.pipelineOk) return Promise.resolve(true);
    if (!this.pipelinePromise) {
      this.pipelinePromise = this.post(this.stagesMessage())
        .then((r) => {
          if (r.ok) this.pipelineOk = true;
          else this.queue(this.stagesMessage());
          return r.ok;
        })
        .finally(() => { this.pipelinePromise = null; });
    }
    return this.pipelinePromise;
  }

  async sendNow(msg) {
    try {
      fs.writeFileSync(path.join(this.runDir, 'status.json'), JSON.stringify(this.local(), null, 2));
    } catch {}
    if (!this.endpoint()) return false;
    if (msg.type === 'pipeline') {
      const ok = await this.ensurePipeline();
      return ok;
    }
    if (!this.pipelineOk) await this.ensurePipeline();
    let r = await this.post(msg);
    if (!r.ok && r.status === 400 && /stages first|pipeline/i.test(r.problems || '')) {
      // the server lost or never got our stage list: resend it, then retry this message once
      this.pipelineOk = false;
      if (await this.ensurePipeline()) r = await this.post(msg);
    }
    if (!r.ok) this.queue(msg);
    return r.ok;
  }

  queue(msg) {
    try {
      fs.appendFileSync(path.join(this.runDir, 'status-outbox.jsonl'), JSON.stringify(msg) + '\n');
    } catch {}
  }

  async start() {
    await this.send(this.stagesMessage());
    this.startTimer();
    return this.send(this.heartbeat());
  }

  startTimer() {
    this.stopTimer();
    this.timer = setInterval(() => this.beat(), this.cfg.intervalMs);
    this.timer.unref?.();
  }

  // after done, heartbeats stop (the tile is green) until resume() is called for new work
  beat() {
    if (this.finished) return Promise.resolve(false);
    return this.send(this.heartbeat());
  }

  resume() {
    this.finished = false;
    this.startTimer();
  }

  async done() {
    this.finished = true;
    this.stopTimer();
    if (this.trailing) clearTimeout(this.trailing);
    this.trailing = null;
    this.queue_ = [];
    await Promise.allSettled([...this.pending]);
    return this.send(this.doneMessage());
  }

  stopTimer() {
    if (this.timer) clearInterval(this.timer);
  }
}
