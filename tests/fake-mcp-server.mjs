// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A local stdio MCP server for tests. argv[2] picks the behaviour: ok, navigate-fails, dies, silent, no-palace, no-chroma.
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// argv[3], when given, is a file the server writes its environment and arguments to on start.
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify({ env: process.env, argv: process.argv.slice(2) }));

const mode = process.argv[2] ?? 'ok';
if (mode === 'dies') {
  process.stderr.write(`boot failed: Chromium sandboxing failed! token=${process.env.FAKE_SECRET ?? ''}\n`);
  process.exit(1);
}
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
let initialized = false;
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (mode === 'silent') return;
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
  else if (method === 'notifications/initialized') initialized = true;
  else if (!initialized) send({ id, error: { code: -32002, message: 'not initialized' } });
  else if (method === 'tools/list') send({ id, result: { tools: [{ name: 'browser_navigate', inputSchema: { type: 'object' } }, { name: 'other', inputSchema: { type: 'object' } }] } });
  else if (method === 'tools/call' && params.name === 'mempalace_status') {
    const text = mode === 'no-palace' ? { error: 'No palace found', hint: 'Run: mempalace init <dir> && mempalace mine <dir>' }
      : mode === 'no-chroma' ? { status: 'uninitialized', message: 'palace has no chroma.sqlite3 yet' } : { total_drawers: 3, wings: {} };
    send({ id, result: { content: [{ type: 'text', text: JSON.stringify(text) }] } });
  } else if (method === 'tools/call') {
    const good = params.name === 'browser_navigate' && params.arguments.url === 'about:blank' && mode !== 'navigate-fails';
    send({ id, result: good ? { content: [{ type: 'text', text: 'navigated' }] } : { isError: true, content: [{ type: 'text', text: 'Target page, context or browser has been closed' }] } });
  }
});
