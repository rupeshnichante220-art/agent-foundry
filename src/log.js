import fs from 'node:fs';
import path from 'node:path';

// Append-only JSONL audit trail. Every decision, gate, LLM call and human
// intervention lands here so judges (and we) can replay what the factory did.
export class Logger {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.eventsFile = path.join(dir, 'events.jsonl');
    this.humanFile = path.join(dir, 'human-input.jsonl');
  }

  event(type, data = {}) {
    const rec = { ts: new Date().toISOString(), ...data, type };
    fs.appendFileSync(this.eventsFile, JSON.stringify(rec) + '\n');
    const brief = Object.entries(data)
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 80) : JSON.stringify(v)?.slice(0, 80)}`)
      .join(' ');
    console.log(`[${type}] ${brief}`);
    return rec;
  }

  human(note, who = 'operator') {
    const rec = { ts: new Date().toISOString(), who, note };
    fs.appendFileSync(this.humanFile, JSON.stringify(rec) + '\n');
    this.event('human_input', { who, note });
    return rec;
  }

  // Full prompt + response of every model call, kept in the repo as evidence.
  call(n, role, rec) {
    const dir = path.join(this.dir, 'calls');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${String(n).padStart(4, '0')}-${role}.json`), JSON.stringify({ ts: new Date().toISOString(), role, ...rec }, null, 2));
  }

  humanCount() {
    try {
      return fs.readFileSync(this.humanFile, 'utf8').split('\n').filter(Boolean).length;
    } catch {
      return 0;
    }
  }
}
