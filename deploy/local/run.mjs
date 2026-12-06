// npm run local : the whole system on this machine at http://127.0.0.1:8080
import { startStack } from './stack.mjs';
const stack = await startStack({ publicPort: Number(process.env.PORT ?? 8080), version: process.env.APP_VERSION ?? 'local', ...(process.env.STUDENT_API_KEY ? { studentKey: process.env.STUDENT_API_KEY } : {}) });
console.log(`\nTutor stack is up at ${stack.url}`);
console.log(stack.usingStudentBridge ? 'Model: the class service, through your shared student key (real answers and judging; tool choice is scripted).' : stack.usingFakeProvider ? 'No OPENAI_API_KEY set: the model is a scripted stand-in (plumbing and guardrails only).' : 'Using the real provider through the LLM gateway.');
console.log(`Local access key for this run: ${stack.studentKey}\nCtrl+C to stop.`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await stack.stop(); process.exit(0); });
