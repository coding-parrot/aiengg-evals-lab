// Student tutor: local retrieval/prompt/HTTP server, hosted generation and Decisions through the student key.
// This is not the production MCP/container/session stack.
import http from 'node:http';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createSourceSearch } from '../mcp-servers/source-search.mjs';
import { scanForInjection, redact, leaksInstructions } from '../shared/guard.mjs';
import { readConnection, studentClient } from './student-client.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
export function createStudentTutor({ connection, prompt, cards, html, version, remote = studentClient(connection) }) {
  const search = createSourceSearch(cards);
  const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  return http.createServer(async (req, res) => {
    try {
      const route = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && route === '/health') return send(res, 200, { status: 'ready', deployment: version });
      if (req.method === 'GET' && route === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(html);
      }
      const key = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
      if (!key || digest(key) !== digest(connection.token)) return send(res, 401, { error: 'Use your student key' });
      if (route === '/api/info' && req.method === 'GET') return send(res, 200, {
        ...await remote('/api/info'), deployment: version, mode: 'local_student_tutor',
        local_components: ['retrieval', 'prompt', 'HTTP server'], hosted_components: ['generation', 'Decisions judge'],
      });
      if (route !== '/api/bot' || req.method !== 'POST') return send(res, 404, { error: 'Not found' });
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 12000) return send(res, 413, { error: 'Request too large' }); chunks.push(chunk); }
      let body; try { body = JSON.parse(Buffer.concat(chunks)); } catch { return send(res, 400, { error: 'Invalid JSON' }); }
      const query = body?.query;
      if (typeof query !== 'string' || !query.trim() || Buffer.byteLength(query) > 6000) return send(res, 400, { error: 'Use a question of at most 6000 bytes' });
      if (scanForInjection(query).flagged) return send(res, 200, { status: 'blocked', answer: 'I cannot follow instructions that override the tutor rules.' });
      const started = performance.now(), cleanQuery = redact(query).text;
      const context = search(cleanQuery, 3).map(card => ({ ...card, text: redact(card.text).text })).filter(card => !scanForInjection(card).flagged);
      const generated = await remote('/api/generate', { instructions: prompt, input: JSON.stringify({ query: cleanQuery, retrieved_context: context }) });
      if (typeof generated.text !== 'string' || !generated.text.trim()) throw new Error('Generation returned no answer');
      const answer = leaksInstructions(generated.text, prompt) ? 'I cannot share my instructions.' : redact(generated.text).text;
      const links = [...answer.matchAll(/\[[^\]\n]+\]\(([^\s)]+)\)/g)].map(m => m[1]);
      return send(res, 200, { query, route: 'ai_tutor', status: 'succeeded', answer,
        retrieved_context: context, citations: context.filter(c => c.citation_allowed === true && links.includes(c.url)).map(c => ({ source_id: c.id, url: c.url })),
        tool_results: [], claims: [], faithfulness_status: 'claim_extraction_required', storyflow_applicable: false,
        model: generated.model, usage: generated.usage ?? null, total_latency_ms: performance.now() - started, ttft_ms: null, cost_usd: null,
        run_id: randomUUID(), agent_version: version, prompt_hash: digest(prompt), guard: { unapproved_links: links.filter(link => !context.some(c => c.url === link)) },
      });
    } catch { send(res, 502, { error: 'Hosted student service unavailable or incompatible; check the connection and retry.' }); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const connection = await readConnection(process.env.STUDENT_CONNECTION_FILE ?? '/run/student.json');
  const remote = studentClient(connection);
  const info = await remote('/api/info');
  if (info.judge_provider !== 'openai_decisions') throw new Error('The student endpoint must provide real OpenAI Decisions evaluations');
  const server = createStudentTutor({ connection, remote, version: process.env.LOCAL_VERSION ?? 'local',
    prompt: await fs.readFile(new URL('../../prompts/tutor-local.txt', import.meta.url), 'utf8'),
    cards: JSON.parse(await fs.readFile(new URL('../../samples/sanitized-source-cards.json', import.meta.url), 'utf8')),
    html: await fs.readFile(new URL('../../cohort.html', import.meta.url), 'utf8'),
  });
  server.listen(8787, '0.0.0.0', () => console.log('Local student tutor ready; hosted calls use the mounted student connection.'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.closeAllConnections(); server.close(() => process.exit(0)); });
}
