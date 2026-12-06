// A stand-in for the model provider that is powered by the class's shared student key, so a student can run
// the whole stack locally with real model answers and real Decisions judging, and no OpenAI key.
// It imitates the two endpoints the LLM gateway calls and forwards them to the classroom service:
//   /v1/decisions -> /api/judge     (same typed questions, real Decisions answers)
//   /v1/responses -> /api/generate  (real text generation; the classroom service has no tool calling)
// Tool choice is therefore scripted: on a task's first turn the bridge asks for one course search with the
// learner's question, then the real model writes the answer from what the search returned. The agent loop,
// the gateways and every guardrail run unchanged. The student key never leaves this process.
import http from 'node:http';
import '../../tools/env.mjs';                       // loads the saved classroom connection into the environment
import { cohortJson } from '../../tools/cohort-http.mjs';

// The connection is read once, at start. Eval runners in the same process point COHORT_URL and
// COHORT_ACCESS_TOKEN at the local stack, and the bridge must not follow them there.
function classroom() {
  const base = process.env.COHORT_URL, token = process.env.COHORT_ACCESS_TOKEN, email = process.env.COHORT_STUDENT_EMAIL;
  if (!base || !token) throw new Error('Run `node tools/lab.mjs connect` first: the bridge uses your shared student key.');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(email ? { 'X-Student-Email': email } : {}) };
  return (route, payload) => cohortJson(new URL(route, base).href, { method: 'POST', headers, body: JSON.stringify(payload), redirect: 'error' });
}

const MAX_INPUT = 22000, MAX_INSTRUCTIONS = 7500, MAX_TOOL_OUTPUT = 6000;
const NO_MORE_TOOLS = 'The tool results for this question are already included in the input below. You cannot call any more tools: answer now from them.';
const clip = (text, n) => (text.length > n ? `${text.slice(0, n)} [truncated]` : text);
const contentText = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p.text ?? '').join('\n') : JSON.stringify(c ?? ''));

// The conversation as one text input, the way the classroom endpoint accepts it.
export function transcript(items) {
  const lines = items.map(i => {
    if (i.type === 'function_call') return `Tool call: ${i.name} ${i.arguments}`;
    if (i.type === 'function_call_output') return `Tool result: ${clip(String(i.output), MAX_TOOL_OUTPUT)}`;
    if (i.role === 'assistant') return `Tutor (your earlier answer): ${contentText(i.content)}`;
    return `Learner: ${contentText(i.content)}`;
  });
  let text = lines.join('\n\n');
  // Keep the end of the conversation (the newest question and any revision request) if it is too long.
  if (text.length > MAX_INPUT) text = `[earlier conversation truncated]\n${text.slice(-MAX_INPUT)}`;
  return text;
}

// OpenAI Decisions request -> the classroom's typed question format, and the answers back.
export function labQuestions(questions) {
  return Object.fromEntries(questions.map(q => [q.name, q.type === 'choice'
    ? { type: 'choice', instructions: q.instructions, criteria: Object.fromEntries(q.choices.map(c => [c.value, c.description])) }
    : { type: 'noul', instructions: q.instructions }]));
}

export function studentBridge({ call = classroom() } = {}) {
  const seen = { responses: 0, generated: 0, decisions: 0 };
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
    try {
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (req.url === '/v1/decisions') {
        seen.decisions++;
        const r = await call('/api/judge', { state: clip(String(body.input), MAX_INPUT), questions: labQuestions(body.questions) });
        return send(200, { model: r.model, usage: r.usage ?? null, answers: r.raw_answers ?? [] });
      }
      if (req.url === '/v1/responses') {
        seen.responses++;
        const items = body.input, tools = (body.tools ?? []).map(t => t.name);
        const lastUser = [...items].reverse().find(i => i.role === 'user');
        const searched = items.some(i => i.type === 'function_call');
        if (tools.includes('course__search_sources') && !searched) {
          return send(200, { id: `bridge_${seen.responses}`, model: body.model, status: 'completed', usage: { input_tokens: 0, output_tokens: 0 },
            output: [{ type: 'function_call', call_id: `bridge_call_${seen.responses}`, name: 'course__search_sources', arguments: JSON.stringify({ query: contentText(lastUser?.content).slice(0, 200) }) }] });
        }
        seen.generated++;
        const instructions = clip(`${body.instructions}${searched ? `\n\n${NO_MORE_TOOLS}` : ''}`, MAX_INSTRUCTIONS);
        const r = await call('/api/generate', { input: transcript(items), instructions });
        return send(200, { id: r.id ?? `bridge_${seen.responses}`, model: r.model, status: 'completed', usage: r.usage ?? null,
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: r.text }] }] });
      }
      send(404, { error: 'not found' });
    } catch (e) {
      // 429 and 5xx stay retryable for the LLM gateway; the message never carries the student key.
      send(e.status === 429 ? 429 : 502, { error: String(e.message ?? e).replace(/Bearer\s+\S+/g, 'Bearer [REDACTED]') });
    }
  });
  server.seen = seen;
  return server;
}
