// A scripted, OpenAI-compatible fake model. It lets us rehearse the WHOLE factory
// (retries, replans, crashes, reporting) offline and deterministically.
// It proves the plumbing - NOT the quality of any real open model.
import http from 'node:http';

export function startMock(scenario, { port = 0 } = {}) {
  const counts = new Map();
  const calls = [];
  let fail503 = scenario.http503First || 0;
  let garbagePlanner = scenario.garbagePlannerFirst || false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (fail503 > 0) {
        fail503--;
        res.writeHead(503);
        return res.end('busy');
      }
      const j = JSON.parse(body);
      const sys = j.messages[0].content;
      const user = j.messages[1].content;
      const role = /^ROLE: (\w+)/.exec(sys)?.[1];
      const taskId = /TASK_ID: (\S+)/.exec(user)?.[1];
      const key = `${role}:${taskId || ''}`;
      const n = counts.get(key) || 0;
      counts.set(key, n + 1);
      calls.push({ role, taskId, n, model: j.model });
      let text;
      if (role === 'planner' && garbagePlanner) {
        garbagePlanner = false;
        text = 'Sure! Here is my plan in prose, no JSON at all.';
      } else {
        let out;
        if (role === 'explorer') out = scenario.explorer || { summary: 'Small library.', conventions: [] };
        else if (role === 'planner') out = user.includes('CHANGE_REQUEST') ? scenario.replan : scenario.plan;
        else if (role === 'coder') {
          const seq = scenario.coder[taskId] || [];
          out = seq[Math.min(n, seq.length - 1)];
        } else if (role === 'tester') out = scenario.tester?.[taskId] || { files: [], notes: 'none' };
        else if (role === 'browser') {
          const s = scenario.browser || [{ steps: [], done: true }];
          out = s[Math.min(n, s.length - 1)];
        } else if (role === 'reviewer') {
          const s = scenario.reviewer?.[taskId];
          out = s ? s[Math.min(n, s.length - 1)] : { approve: true, issues: [] };
        } else if (role === 'docs') out = { section: '## New feature\n\nAdded by the factory.' };
        else if (role === 'standards') {
          const s = scenario.standards?.[taskId];
          out = s ? s[Math.min(n, s.length - 1)] : { pass: true, violations: [] };
        }
        text = JSON.stringify(out ?? {});
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: text } }],
          usage: { prompt_tokens: Math.ceil((sys.length + user.length) / 4), completion_tokens: Math.ceil(text.length / 4) },
        }),
      );
    });
  });
  return new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port, calls, url: `http://127.0.0.1:${server.address().port}/v1` })),
  );
}

// Collects status POSTs, standing in for the organisers' central URL.
export function startReceiver({ status = 200 } = {}) {
  const posts = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      try {
        posts.push(JSON.parse(body));
      } catch {}
      res.writeHead(status);
      res.end('ok');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, posts, url: `http://127.0.0.1:${server.address().port}/status` })));
}
