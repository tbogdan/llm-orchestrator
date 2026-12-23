// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// No role's text asks for a tool its Claude Code allowlist lacks: a role that must ask, dispatch, browse, load a skill or
// read a server without the tool for it can only skip the step or claim it.
import './state-preload.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agentFiles } from '../adapters/agents.mjs';

const registry = JSON.parse(readFileSync(new URL('../registries/agent-roles.json', import.meta.url), 'utf8'));
const has = (name) => (tools) => tools.includes(name);
const server = (id) => (tools) => tools.some((tool) => new RegExp(`^mcp__(?:plugin_)?${id.replaceAll('-', '-?')}(?:_|$)`).test(tool));

/** What a text asks the role itself to do, and the tool that does it. */
const NEEDS = [
  [/native question mechanism/, 'AskUserQuestion', has('AskUserQuestion')],
  [/Dispatch every shard/, 'Agent', has('Agent')],
  [/real browser run|a browser run|browser check|in a browser|device call/, 'a browser', server('playwright')],
  [/^- Skills:|load and follow the `[\w-]+` skill|\/impeccable/m, 'Skill', has('Skill')],
  [/mempalace_get_drawer|Search project memory/, 'the memory server', server('mempalace')],
  [/Serena\)/, 'the symbol server', server('serena')],
  [/current documentation/, 'the docs server', server('context7')],
  [/run `llm-orchestrator|the command you ran/, 'Bash', has('Bash')],
];

test('no role text requires a tool that the role\'s allowlist lacks', () => {
  const missing = [];
  const used = new Set();
  let judged = 0;
  for (const { path, content } of agentFiles('agents')) {
    const [, front, text] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(content);
    // A step the text gives to the dispatcher is not the role's own.
    const body = text.split('\n').filter((row) => !row.includes('the dispatcher runs')).join('\n');
    const line = front.split('\n').find((row) => row.startsWith('tools: '));
    if (!line) continue; // an open role takes every tool of the session
    judged += 1;
    const tools = line.slice('tools: '.length).split(', ');
    for (const [pattern, name, granted] of NEEDS) {
      if (!pattern.test(body)) continue;
      used.add(name);
      if (!granted(tools)) missing.push(`${path}: ${name}`);
    }
    const role = registry.roles.find(({ id }) => path === `agents/${id}.md`);
    for (const id of role.mcps) if (!server(id)(tools)) missing.push(`${path}: server ${id}`);
  }
  assert.ok(judged > 5, 'the roles with an allowlist are judged');
  assert.equal(used.size, NEEDS.length, `every requirement is stated by some role: ${[...used].join(', ')}`);
  assert.deepEqual(missing, []);
});

test('the policy links of docs/REFERENCE.md resolve from docs/', () => {
  const file = new URL('../docs/REFERENCE.md', import.meta.url);
  const links = [...readFileSync(file, 'utf8').matchAll(/\]\(([^)#\s]*policies\/[^)#\s]+)/g)].map((match) => match[1]).filter((link) => !link.includes('://'));
  assert.ok(links.length >= 3);
  for (const link of links) assert.doesNotThrow(() => readFileSync(new URL(link, file)), link);
});
