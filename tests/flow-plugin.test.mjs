// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * The generated OpenCode / Kilo flow plugin, loaded the way each plugin API loads it:
 * V1 (OpenCode 1.x, Kilo) calls `server()`; V2 (OpenCode 2.x) calls `setup(ctx)`.
 * The gate is a fake CLI under a fake runtime root: it records what it was sent.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { opencodePluginFile } from '../adapters/hooks.mjs';

const FAKE_CLI = `import { appendFileSync, readFileSync } from "node:fs";
const payload = JSON.parse(readFileSync(0, "utf8"));
appendFileSync(new URL("../calls.jsonl", import.meta.url), JSON.stringify({
  argv: process.argv.slice(2),
  payload,
  noContinue: process.env.LLM_ORCHESTRATOR_NO_CONTINUE ?? null,
  hasPath: Boolean(process.env.PATH),
}) + "\\n");
const answer = (hookSpecificOutput) => process.stdout.write(JSON.stringify({ hookSpecificOutput }));
if (payload.hook_event_name === "UserPromptSubmit") answer({ additionalContext: "NOTICE" });
if (payload.hook_event_name === "PreToolUse" && payload.tool_name === "read") answer({ additionalContext: "NUDGE" });
if (payload.hook_event_name === "PreToolUse" && payload.tool_name === "subagent") answer({ permissionDecision: "deny", permissionDecisionReason: "not routed" });
`;

let renders = 0;
/** Render the plugin for a harness against a fake runtime, and import it as its own module. */
async function load(harness) {
  const base = await mkdtemp(join(tmpdir(), 'flow-plugin-'));
  const runtime = join(base, 'runtime');
  const project = join(base, 'app');
  await mkdir(join(runtime, 'bin'), { recursive: true });
  await mkdir(project, { recursive: true });
  await writeFile(join(runtime, 'bin', 'llm-orchestrator.mjs'), FAKE_CLI);
  const file = join(base, `orchestrate-flow-${harness}-${renders += 1}.mjs`);
  await writeFile(file, opencodePluginFile(runtime, harness));
  const module = await import(file);
  const calls = async () => {
    try {
      return (await readFile(join(runtime, 'calls.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  return { module, project, calls };
}

/** A V2 context: hooks are recorded, and the event stream is fed by the test. */
function fakeContext(directory) {
  const hooks = {};
  const queue = [];
  let wake = null;
  let options = null;
  const register = (domain) => async (name, callback) => {
    hooks[`${domain}.${name}`] = callback;
    return { dispose: async () => {} };
  };
  const ctx = {
    location: { directory },
    session: { hook: register('session') },
    tool: { hook: register('tool') },
    event: {
      subscribe(given) {
        options = given;
        return (async function* stream() {
          while (!given?.signal?.aborted) {
            while (queue.length > 0) yield queue.shift();
            await new Promise((resolve) => {
              wake = resolve;
              given?.signal?.addEventListener('abort', resolve, { once: true });
            });
          }
        })();
      },
    },
  };
  const emit = async (event) => {
    queue.push(event);
    wake?.();
    for (let turn = 0; turn < 50 && queue.length > 0; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { ctx, hooks, emit, subscribed: () => options };
}

for (const harness of ['opencode', 'kilo']) {
  test(`${harness}: the plugin default-exports { id, server, setup } and keeps the named V1 export`, async () => {
    const { module } = await load(harness);
    assert.equal(typeof module.default, 'object');
    assert.equal(Object.getPrototypeOf(module.default), Object.prototype, 'a plain object, not a class or function');
    assert.equal(module.default.id, 'orchestrate-flow');
    assert.equal(typeof module.default.setup, 'function');
    assert.equal(typeof module.OrchestrateFlow, 'function');
    assert.equal(module.default.server, module.OrchestrateFlow, 'V1 object entrypoints call server()');
  });

  test(`${harness}: the rendered plugin imports nothing but node built-ins`, async () => {
    const source = opencodePluginFile('/opt/runtime', harness);
    const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]);
    assert.deepEqual(imports, ['node:child_process', 'node:os', 'node:path']);
    assert.doesNotMatch(source, /@opencode\/plugin|@opencode-ai\/plugin|@kilocode\/plugin/);
  });

  test(`${harness}: V1 — an invoked package command reaches the gate as "/command arguments", once`, async () => {
    const { module, project, calls } = await load(harness);
    const plugin = await module.default.server({ directory: project });
    await plugin['command.execute.before']({ command: 'task', sessionID: 's1', arguments: 'fix the login bug' }, { parts: [] });
    await plugin['chat.message']({ sessionID: 's1', messageID: 'm1' }, { parts: [{ type: 'text', text: '<!-- llm-orchestrator -->\nexpanded template body' }] });
    await plugin['chat.message']({ sessionID: 's1', messageID: 'm2' }, { parts: [{ type: 'text', text: 'and now a plain prompt' }] });
    const sent = await calls();
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0].argv, ['gate', '--project', project]);
    assert.deepEqual(sent[0].payload, { harness, hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt_id: 'm1', prompt: '/task fix the login bug' });
    assert.equal(sent[1].payload.prompt, 'and now a plain prompt', 'the remembered command is forgotten after one message');
    assert.equal(sent[1].payload.harness, harness);
  });

  test(`${harness}: V1 — a command with a leading slash or no arguments is normalised; a foreign command or another session is left alone`, async () => {
    const { module, project, calls } = await load(harness);
    const plugin = await module.OrchestrateFlow({ directory: project });
    await plugin['command.execute.before']({ command: '/incident-start', sessionID: 's1', arguments: '' }, {});
    await plugin['command.execute.before']({ command: 'review', sessionID: 's2', arguments: 'everything' }, {});
    await plugin['chat.message']({ sessionID: 's2', messageID: 'm1' }, { parts: [{ type: 'text', text: 'review body' }] });
    await plugin['chat.message']({ sessionID: 's1', messageID: 'm2' }, { parts: [{ type: 'text', text: 'incident body' }] });
    const prompts = (await calls()).map(({ payload }) => payload.prompt);
    assert.deepEqual(prompts, ['review body', '/incident-start']);
  });

  test(`${harness}: V1 — Stop is sent with LLM_ORCHESTRATOR_NO_CONTINUE=1 and the rest of the environment; other events are not`, async () => {
    const { module, project, calls } = await load(harness);
    const plugin = await module.default.server({ directory: project });
    await plugin.event({ event: { type: 'session.idle', properties: { sessionID: 's1' } } });
    await plugin.event({ event: { type: 'session.deleted', properties: { info: { id: 's1' } } } });
    const sent = await calls();
    assert.deepEqual(sent.map(({ payload }) => payload), [
      { harness, hook_event_name: 'Stop', session_id: 's1' },
      { harness, hook_event_name: 'SessionEnd', session_id: 's1' },
    ]);
    assert.equal(sent[0].noContinue, '1');
    assert.equal(sent[0].hasPath, true, 'the gate keeps PATH');
    assert.equal(sent[1].noContinue, process.env.LLM_ORCHESTRATOR_NO_CONTINUE ?? null);
  });

  test(`${harness}: V2 — setup registers the prompt and tool hooks and subscribes to events; an empty context does nothing`, async () => {
    const { module, project } = await load(harness);
    const { ctx, hooks, subscribed } = fakeContext(project);
    const cleanup = await module.default.setup(ctx);
    assert.deepEqual(Object.keys(hooks).sort(), ['session.prompt', 'tool.execute.after', 'tool.execute.before']);
    assert.ok(subscribed()?.signal instanceof AbortSignal);
    assert.equal(typeof cleanup, 'function');
    cleanup();
    assert.equal(subscribed().signal.aborted, true, 'cleanup ends the event subscription');

    for (const partial of [{}, undefined, { session: {}, tool: null, event: { subscribe: 'no' } }, { location: {}, session: { hook: async () => { throw new Error('unknown hook'); } }, tool: { hook: () => { throw new Error('sync'); } }, event: { subscribe: () => { throw new Error('no stream'); } } }]) {
      await assert.doesNotReject(async () => { (await module.default.setup(partial))?.(); });
    }
  });

  test(`${harness}: V2 — prompt, tool and session events reach the gate with the V1 payload shapes`, async () => {
    const { module, project, calls } = await load(harness);
    const { ctx, hooks, emit } = fakeContext(project);
    const cleanup = await module.default.setup(ctx);

    await hooks['session.prompt']({ sessionID: 's1', messageID: 'm1', prompt: { text: 'fix the bug' }, delivery: 'steer' });
    // The once-per-session notice rides on the next tool output, with that tool's own nudge.
    await hooks['tool.execute.before']({ tool: 'read', input: { filePath: 'AGENTS.md' }, sessionID: 's1', messageID: 'm1', id: 'c1', agent: 'build', codemode: false });
    const text = { tool: 'read', sessionID: 's1', id: 'c1', status: 'completed', result: Object.freeze({ content: 'file body' }) };
    await hooks['tool.execute.after'](text);
    assert.deepEqual(text.result, { content: 'file body\n\nNOTICE\n\nNUDGE' });

    await hooks['tool.execute.before']({ tool: 'read', input: {}, sessionID: 's1', id: 'c2' });
    const parts = { tool: 'read', sessionID: 's1', id: 'c2', status: 'completed', result: { content: [{ type: 'text', text: 'a' }], metadata: { k: 1 } } };
    await hooks['tool.execute.after'](parts);
    assert.deepEqual(parts.result, { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'NUDGE' }], metadata: { k: 1 } });

    // A failed call has no result to carry the note: it waits for the session's next tool output.
    await hooks['tool.execute.before']({ tool: 'read', input: {}, sessionID: 's1', id: 'c3' });
    await hooks['tool.execute.after']({ tool: 'read', sessionID: 's1', id: 'c3', status: 'error', error: { message: 'boom' } });
    await hooks['tool.execute.before']({ tool: 'shell', input: { command: 'ls' }, sessionID: 's1', id: 'c4' });
    const later = { tool: 'shell', sessionID: 's1', id: 'c4', status: 'completed', result: { content: 'out' } };
    await hooks['tool.execute.after'](later);
    assert.equal(later.result.content, 'out\n\nNUDGE');

    // Neither a Code Mode result (it returns to a script) nor a result with no content is edited.
    await hooks['tool.execute.before']({ tool: 'read', input: {}, sessionID: 's1', id: 'c4a', codemode: true });
    const scripted = { tool: 'read', sessionID: 's1', id: 'c4a', codemode: true, status: 'completed', result: { content: '{"rows":1}' } };
    await hooks['tool.execute.after'](scripted);
    assert.deepEqual(scripted.result, { content: '{"rows":1}' });
    await hooks['tool.execute.before']({ tool: 'glob', input: {}, sessionID: 's1', id: 'c4b' });
    const typed = { tool: 'glob', sessionID: 's1', id: 'c4b', status: 'completed', result: { output: 'typed value' } };
    await hooks['tool.execute.after'](typed);
    assert.deepEqual(typed.result, { output: 'typed value' });
    await hooks['tool.execute.before']({ tool: 'glob', input: {}, sessionID: 's1', id: 'c4c' });
    const carried = { tool: 'glob', sessionID: 's1', id: 'c4c', status: 'completed', result: { content: 'files' } };
    await hooks['tool.execute.after'](carried);
    assert.equal(carried.result.content, 'files\n\nNUDGE', 'the held reminder is delivered once, on the next model-visible output');

    // A subagent the gate refuses is stopped by throwing, as in V1.
    await assert.rejects(async () => hooks['tool.execute.before']({ tool: 'subagent', input: { agent: 'general' }, sessionID: 's1', id: 'c5' }), /not routed/);

    await emit({ type: 'session.created', data: { sessionID: 'child', parentID: 's1' } });
    await hooks['tool.execute.before']({ tool: 'grep', input: { pattern: 'x' }, sessionID: 'child', id: 'c6' });
    await hooks['session.prompt']({ sessionID: 'child', messageID: 'm9', prompt: { text: 'subagent brief' } });
    await emit({ type: 'session.idle', data: { sessionID: 'child' } });
    await emit({ type: 'session.idle', data: { sessionID: 's1' } });
    await emit({ type: 'session.deleted', data: { sessionID: 's1' } });
    cleanup();

    const sent = await calls();
    for (const call of sent) {
      assert.equal(call.payload.harness, harness);
      assert.deepEqual(call.argv, ['gate', '--project', project]);
    }
    assert.deepEqual(sent.map(({ payload }) => payload).map(({ harness: _harness, ...rest }) => rest), [
      { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt_id: 'm1', prompt: 'fix the bug' },
      { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'read', tool_input: { filePath: 'AGENTS.md' }, tool_use_id: 'c1' },
      { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'read', tool_input: {}, tool_use_id: 'c2' },
      { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'read', tool_input: {}, tool_use_id: 'c3' },
      { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'shell', tool_input: { command: 'ls' }, tool_use_id: 'c4' },
      { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'read', tool_input: {}, tool_use_id: 'c4a' },
      { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'glob', tool_input: {}, tool_use_id: 'c4b' },
      { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'glob', tool_input: {}, tool_use_id: 'c4c' },
      { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'subagent', tool_input: { agent: 'general' }, tool_use_id: 'c5' },
      { hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'child' },
      { hook_event_name: 'PreToolUse', session_id: 's1', agent_id: 'child', tool_name: 'grep', tool_input: { pattern: 'x' }, tool_use_id: 'c6' },
      { hook_event_name: 'Stop', session_id: 's1' },
      { hook_event_name: 'SessionEnd', session_id: 's1' },
    ]);
    const stop = sent.find(({ payload }) => payload.hook_event_name === 'Stop');
    assert.equal(stop.noContinue, '1');
    assert.equal(stop.hasPath, true);
  });

  test(`${harness}: V2 — events of another location are ignored`, async () => {
    const { module, project, calls } = await load(harness);
    const { ctx, emit } = fakeContext(project);
    const cleanup = await module.default.setup(ctx);
    await emit({ type: 'session.idle', location: { directory: '/somewhere/else' }, data: { sessionID: 'other' } });
    await emit({ type: 'session.idle', location: { directory: project }, data: { sessionID: 'mine' } });
    cleanup();
    assert.deepEqual((await calls()).map(({ payload }) => payload.session_id), ['mine']);
  });
}

test('the plugin command list matches the gate package commands', async () => {
  const { PACKAGE_COMMANDS } = await import('../lib/flow-gate.mjs');
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../adapters/hooks.mjs', import.meta.url), 'utf8');
  const list = JSON.parse(source.match(/const PLUGIN_COMMANDS = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
  assert.deepEqual([...list].sort(), [...PACKAGE_COMMANDS].sort());
});

test('Codex flow hooks name their harness, so a SessionStart brief is for Codex', async () => {
  const { codexHookGroups } = await import('../adapters/hooks.mjs');
  const commands = JSON.stringify(codexHookGroups('/rt'));
  assert.match(commands, /gate --project .* --harness codex/);
});

for (const harness of ['opencode', 'kilo']) {
  const input = { questions: [{ question: 'Skip?', header: 'Skip', options: [] }] };
  const posts = async (calls) => (await calls()).map(({ payload }) => payload).filter((payload) => payload.hook_event_name === 'PostToolUse');

  test(`${harness}: V1 — only the question tool's result is sent after it ran, with its answers; child sessions are not`, async () => {
    const { module, project, calls } = await load(harness);
    const plugin = await module.default.server({ directory: project });
    await plugin.event({ event: { type: 'session.created', properties: { info: { id: 'child', parentID: 's1' } } } });
    const output = { title: 'Asked 1 question', output: 'text', metadata: { answers: [['Yes']] } };
    await plugin['tool.execute.after']({ tool: 'bash', sessionID: 's1', callID: 'c0', args: {} }, { output: 'x', metadata: {} });
    await plugin['tool.execute.after']({ tool: 'question', sessionID: 'child', callID: 'c1', args: input }, output);
    await plugin['tool.execute.after']({ tool: 'question', sessionID: 's1', callID: 'c2', args: input }, output);
    assert.deepEqual(await posts(calls), [{ harness, hook_event_name: 'PostToolUse', session_id: 's1', tool_name: 'question', tool_input: input, tool_response: { answers: [['Yes']] }, tool_use_id: 'c2' }]);
    assert.equal((await calls()).length, 2, 'the child start and the answer: no other call runs the gate after it');
    assert.equal(output.output, 'text');
  });

  test(`${harness}: V2 — a completed question is sent after it ran; a failed one and other tools are not`, async () => {
    const { module, project, calls } = await load(harness);
    const { ctx, hooks, emit } = fakeContext(project);
    const cleanup = await module.default.setup(ctx);
    await emit({ type: 'session.created', location: { directory: project }, data: { sessionID: 'child', parentID: 's1' } });
    const result = { output: { answers: [['Yes']] }, content: 'User has answered', metadata: { answers: [['Yes']] } };
    await hooks['tool.execute.after']({ tool: 'shell', sessionID: 's1', id: 'c0', input: {}, status: 'completed', result: { content: 'out' } });
    await hooks['tool.execute.after']({ tool: 'question', sessionID: 's1', id: 'c1', input, status: 'error', error: { message: 'dismissed' } });
    await hooks['tool.execute.after']({ tool: 'question', sessionID: 'child', id: 'c2', input, status: 'completed', result });
    await hooks['tool.execute.after']({ tool: 'question', sessionID: 's1', id: 'c3', input, status: 'completed', result });
    await hooks['tool.execute.after']({ tool: 'question', sessionID: 's1', id: 'c4', input, status: 'completed', result: { content: 'x', metadata: { answers: [], dismissed: true } } });
    cleanup();
    assert.deepEqual((await posts(calls)).map(({ tool_use_id, tool_response }) => [tool_use_id, tool_response]), [['c3', { answers: [['Yes']] }], ['c4', { answers: [], dismissed: true }]]);
    assert.equal(result.content, 'User has answered');
  });

  // G7-8: a DEPLOY run's push waits for a test run that passed; the bash tool reports its exit code in `metadata.exit`.
  test(`${harness}: G7-8 — a shell call is sent after it ran, passed or failed by its exit code; one with no exit code is not`, async () => {
    const results = async (calls) => (await calls()).map(({ payload }) => payload).filter((payload) => /^PostToolUse/.test(payload.hook_event_name))
      .map(({ hook_event_name, tool_use_id, tool_response, error }) => [hook_event_name, tool_use_id, tool_response ?? error]);
    const v1 = await load(harness);
    const plugin = await v1.module.default.server({ directory: v1.project });
    await plugin['tool.execute.after']({ tool: 'bash', sessionID: 's1', callID: 'c0', args: { command: 'ls -la' } }, { output: 'x', metadata: { exit: 0 } });
    await plugin['tool.execute.after']({ tool: 'bash', sessionID: 's1', callID: 'c1', args: { command: 'npm test' } }, { output: 'x', metadata: { exit: 1 } });
    await plugin['tool.execute.after']({ tool: 'bash', sessionID: 's1', callID: 'c2', args: { command: 'npm test' } }, { output: 'x', metadata: { exit: 0 } });
    await plugin['tool.execute.after']({ tool: 'bash', sessionID: 's1', callID: 'c3', args: { command: 'npm test' } }, { output: 'x', metadata: {} });
    // Which of them matter is the gate's to judge (`gate` returns early for the rest), so `ls` is sent too.
    assert.deepEqual(await results(v1.calls), [['PostToolUse', 'c0', { exit_code: 0 }], ['PostToolUseFailure', 'c1', 'Exit code 1'], ['PostToolUse', 'c2', { exit_code: 0 }]], 'V1: no exit code reported, nothing sent');

    const v2 = await load(harness);
    const { ctx, hooks } = fakeContext(v2.project);
    const cleanup = await v2.module.default.setup(ctx);
    await hooks['tool.execute.after']({ tool: 'bash', sessionID: 's1', id: 'd1', input: { command: 'pytest -q' }, status: 'error', error: { message: 'failed' } });
    await hooks['tool.execute.after']({ tool: 'bash', sessionID: 's1', id: 'd2', input: { command: 'pytest -q' }, status: 'completed', result: { content: 'ok', metadata: { exit: 0 } } });
    await hooks['tool.execute.after']({ tool: 'bash', sessionID: 's1', id: 'd3', input: { command: 'git status' }, status: 'completed', result: { content: 'ok', metadata: { exit: 0 } } });
    // G3: OpenCode 2's shell tool also types the code as `output.exitCode`; a result with neither sends nothing.
    await hooks['tool.execute.after']({ tool: 'bash', sessionID: 's1', id: 'd4', input: { command: 'npm test' }, status: 'completed', result: { content: 'ok', output: { output: 'ok', exitCode: 2 } } });
    await hooks['tool.execute.after']({ tool: 'bash', sessionID: 's1', id: 'd5', input: { command: 'npm test' }, status: 'completed', result: { content: 'ok', output: { output: 'ok', exitCode: 0 } } });
    await hooks['tool.execute.after']({ tool: 'bash', sessionID: 's1', id: 'd6', input: { command: 'npm test' }, status: 'completed', result: { content: 'ok', output: { output: 'ok', exitCode: null } } });
    cleanup();
    assert.deepEqual(await results(v2.calls), [['PostToolUseFailure', 'd1', 'Exit code 1'], ['PostToolUse', 'd2', { exit_code: 0 }], ['PostToolUse', 'd3', { exit_code: 0 }],
      ['PostToolUseFailure', 'd4', 'Exit code 2'], ['PostToolUse', 'd5', { exit_code: 0 }]], 'V2');
  });
}

// G5: a one-shot `run` is the one session these plugins know to be non-interactive (its process arguments, as Kilo 7.8.40
// showed them: `["bun", "/$bunfs/root/kilo", "run", …]`; the TUI loads plugins in `…/tui/worker.js`). Only then is the
// gate told `headless: true`; an interactive `run -i`, an attached run, `serve` and the TUI are never marked.
for (const harness of ['opencode', 'kilo']) {
  test(`${harness}: G5 — the plugin marks a one-shot run headless, and nothing else`, async () => {
    const cases = [
      [['bun', `/$bunfs/root/${harness}`, 'run', 'fix the bug'], true],
      [['bun', `/$bunfs/root/${harness}`, 'run', '--model', 'p/m', 'fix the bug'], true],
      [['bun', `/$bunfs/root/${harness}`, 'run', '--interactive', 'fix the bug'], false],
      [['bun', `/$bunfs/root/${harness}`, 'run', '-i', 'fix the bug'], false],
      [['bun', `/$bunfs/root/${harness}`, 'run', '--attach', 'http://localhost:4096', 'fix'], false],
      [['bun', '/$bunfs/root/src/cli/tui/worker.js'], false],
      [['bun', `/$bunfs/root/${harness}`], false],
      [['bun', `/$bunfs/root/${harness}`, 'serve'], false],
    ];
    const saved = process.argv;
    try {
      for (const [argv, headless] of cases) {
        process.argv = argv;
        const loaded = await load(harness);
        process.argv = saved;
        const plugin = await loaded.module.default.server({ directory: loaded.project });
        await plugin['chat.message']({ sessionID: 's1', messageID: 'm1' }, { parts: [{ type: 'text', text: 'hi' }] });
        const sent = (await loaded.calls()).map(({ payload }) => payload);
        assert.ok(sent.length > 0, `${argv.join(' ')}: the prompt reached the gate`);
        for (const payload of sent) assert.equal(payload.headless === true, headless, `${argv.join(' ')}: headless ${headless}`);
      }
    } finally {
      process.argv = saved;
    }
  });
}
