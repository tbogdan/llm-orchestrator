// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Claude Code agent files: the `tools` allowlist per role, the denials of open read-only roles, the worker run rules,
// the autoCompactWindow of long-working roles, and the Skills line of roles without the Skill tool.
import './state-preload.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agentFiles } from '../adapters/agents.mjs';

const registry = JSON.parse(readFileSync(new URL('../registries/agent-roles.json', import.meta.url), 'utf8'));
const roleOf = (id) => registry.roles.find((role) => role.id === id);
const claude = agentFiles('agents');
const fileOf = (id) => claude.find(({ path }) => path === `agents/${id}.md`);

function frontmatterOf(content) {
  const [, block, body] = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/) ?? [];
  assert.ok(block !== undefined, 'a rendered agent file opens with a frontmatter block');
  const values = Object.fromEntries(block.split('\n').map((line) => {
    const index = line.indexOf(': ');
    return [line.slice(0, index), line.slice(index + 2)];
  }));
  return { values, body };
}
const list = (value) => (value ? value.split(', ') : []);

const OPEN = ['general', 'production-telemetry-collector', 'provider-webhook-specialist', 'db-concurrency-specialist', 'db-migration-author'];
const SERENA_NAMES = ['mcp__serena', 'mcp__plugin_serena_serena'];
const MEMORY_NAMES = ['mcp__mempalace', 'mcp__plugin_mempalace_mempalace'];
const DOCS_NAMES = ['mcp__context7', 'mcp__plugin_context7_context7'];
const SERENA_READ = ['initial_instructions', 'get_symbols_overview', 'find_symbol', 'find_referencing_symbols', 'find_declaration', 'find_implementations', 'get_diagnostics_for_file'];
const MEMORY_READ = ['mempalace_search', 'mempalace_get_drawer', 'mempalace_get_drawers', 'mempalace_list_drawers', 'mempalace_list_rooms', 'mempalace_status', 'mempalace_kg_query'];
const DOCS_READ = ['resolve-library-id', 'query-docs'];
const EXA_READ = ['web_search_exa', 'web_fetch_exa'];
const exact = (servers, tools) => servers.flatMap((server) => tools.map((tool) => `${server}__${tool}`));
const READ_LIST = new Set(['Bash', 'Read', 'Grep', 'Glob', 'ToolSearch', 'WebSearch', 'WebFetch',
  ...exact(SERENA_NAMES, SERENA_READ), ...exact(MEMORY_NAMES, MEMORY_READ), ...exact(DOCS_NAMES, DOCS_READ),
  ...exact(['mcp__plugin_exa_exa', 'mcp__exa'], EXA_READ)]);
const WRITE_MEMORY = exact(MEMORY_NAMES, ['mempalace_add_drawer', 'mempalace_checkpoint']);
const SERENA_WRITE = ['replace_symbol_body', 'insert_after_symbol', 'insert_before_symbol', 'rename_symbol', 'replace_content', 'create_text_file', 'execute_shell_command', 'replace_in_files', 'safe_delete_symbol', 'write_memory', 'edit_memory', 'delete_memory', 'rename_memory'];

test('a read-only role with an allowlist names no server as a whole, only exact read tools', () => {
  for (const role of registry.roles.filter((item) => item.permission_profile === 'RO' && !OPEN.includes(item.id))) {
    const tools = list(frontmatterOf(fileOf(role.id).content).values.tools);
    for (const tool of tools) assert.ok(READ_LIST.has(tool), `${role.id}: ${tool} is not a fixed read tool`);
    for (const server of [...SERENA_NAMES, ...MEMORY_NAMES, ...DOCS_NAMES]) assert.ok(!tools.includes(server), `${role.id}: ${server} is a server-level name`);
    for (const write of ['Edit', 'Write', 'NotebookEdit', ...WRITE_MEMORY]) assert.ok(!tools.includes(write), `${role.id}: ${write} is not in the allowlist`);
    for (const base of ['Bash', 'Read', 'Grep', 'Glob', 'ToolSearch']) assert.ok(tools.includes(base), `${role.id}: names ${base}`);
    assert.equal(frontmatterOf(fileOf(role.id).content).values.disallowedTools, 'Write, Edit, NotebookEdit', `${role.id}: edit tools withheld`);
  }
});

test('the advisor reads the web through the exact exa tools', () => {
  const tools = list(frontmatterOf(fileOf('advisor').content).values.tools);
  for (const tool of ['WebSearch', 'WebFetch', 'mcp__plugin_exa_exa__web_search_exa', 'mcp__plugin_exa_exa__web_fetch_exa', 'mcp__exa__web_search_exa', 'mcp__exa__web_fetch_exa']) assert.ok(tools.includes(tool), `advisor: ${tool}`);
});

test('a writer names the whole symbol server and the memory read tools plus add_drawer and checkpoint', () => {
  for (const role of registry.roles.filter((item) => item.permission_profile === 'RW' && !OPEN.includes(item.id))) {
    const tools = list(frontmatterOf(fileOf(role.id).content).values.tools);
    for (const server of SERENA_NAMES) assert.ok(tools.includes(server), `${role.id}: ${server} whole`);
    for (const tool of exact(MEMORY_NAMES, [...MEMORY_READ, 'mempalace_add_drawer', 'mempalace_checkpoint'])) assert.ok(tools.includes(tool), `${role.id}: ${tool}`);
    assert.ok(tools.includes('Edit') && tools.includes('Write'), `${role.id}: a writing role names Edit and Write`);
    assert.ok(!tools.includes('WebSearch'), `${role.id}: no web research`);
  }
});

test('the orchestrator keeps a complete allowlist: Agent, Skill, sequential thinking, memory writes and the read tools', () => {
  const tools = list(frontmatterOf(fileOf('orchestrator').content).values.tools);
  for (const tool of ['Agent', 'Skill', 'mcp__sequentialthinking', 'mcp__sequential-thinking', 'mcp__mempalace__mempalace_add_drawer', 'mcp__mempalace__mempalace_checkpoint', 'mcp__serena__find_symbol']) assert.ok(tools.includes(tool), `orchestrator: ${tool}`);
  for (const write of ['Edit', 'Write']) assert.ok(!tools.includes(write), `orchestrator: ${write} is not granted`);
});

test('open roles carry no tools line; a read-only open role withholds the known write tools of both servers', () => {
  for (const id of OPEN) {
    const { values } = frontmatterOf(fileOf(id).content);
    assert.equal(values.tools, undefined, `${id}: an open role has no allowlist`);
    if (roleOf(id).permission_profile === 'RO') {
      for (const tool of SERENA_WRITE) {
        assert.ok(values.disallowedTools.includes(`mcp__serena__${tool}`), `${id}: denies mcp__serena__${tool}`);
        assert.ok(values.disallowedTools.includes(`mcp__plugin_serena_serena__${tool}`), `${id}: denies the plugin spelling of ${tool}`);
      }
      assert.ok(values.disallowedTools.includes('mcp__mempalace__mempalace_add_drawer'), `${id}: denies add_drawer`);
    }
  }
});

test('the Skills line is dropped from a Claude Code file whose role has no Skill tool, and kept elsewhere', () => {
  for (const id of ['backend-fixer', 'test-engineer', 'code-reviewer', 'explore']) {
    assert.doesNotMatch(frontmatterOf(fileOf(id).content).body, /^- Skills:/m, `${id}: no skill it cannot load`);
  }
  for (const id of ['frontend-fixer', 'frontend-specialist', 'orchestrator', 'general', 'provider-webhook-specialist']) {
    assert.match(frontmatterOf(fileOf(id).content).body, /^- Skills:/m, `${id}: the skills it can load are named`);
  }
  for (const { path, content } of agentFiles('agents', 'opencode')) assert.match(frontmatterOf(content).body, /^- Skills:/m, `${path}: other harnesses keep the Skills line`);
});

test('only the orchestrator is granted the Agent tool', () => {
  for (const role of registry.roles) {
    const { values } = frontmatterOf(fileOf(role.id).content);
    if (role.id !== 'orchestrator') assert.ok(!list(values.tools).includes('Agent'), `${role.id}: no nested dispatch`);
  }
});

test('code-reviewer names no author skill', () => {
  assert.deepEqual(roleOf('code-reviewer').skills, []);
  const { body } = frontmatterOf(fileOf('code-reviewer').content);
  assert.doesNotMatch(body, /requesting-code-review|receiving-code-review/);
});

test('writers add the smallest-change rule to the report line; worker bodies carry the run rules and never the core skill load', () => {
  for (const role of registry.roles) {
    const { body } = frontmatterOf(fileOf(role.id).content);
    if (role.id === 'orchestrator') {
      assert.match(body, /Mandatory — before acting, load and follow the `orchestrate-core` skill/);
      continue;
    }
    assert.doesNotMatch(body, /orchestrate-core|Mandatory — before acting/, `${role.id}: no core skill load`);
    assert.match(body, /You work inside the parent's run: never open or close one\. Everything you need is in your prompt\./, `${role.id}: run rule`);
    assert.match(body, /Search project memory for the area first/, `${role.id}: memory first`);
    assert.match(body, /report in at most 40 lines\./, `${role.id}: report size`);
    assert.match(body, /Send independent reads and searches together/, `${role.id}: batching`);
    assert.match(body, /Serena/, `${role.id}: symbol server line`);
    assert.equal(/smallest change that solves the task/.test(body), role.permission_profile === 'RW', `${role.id}: the writer rule is for writers`);
  }
});

test('long-working roles carry one autoCompactWindow of 150000; no other role and no other harness does', () => {
  const long = new Set(registry.roles.filter((role) => role.permission_profile === 'RW' || ['code-reviewer', 'adversarial-skeptic', 'general'].includes(role.id)).map((role) => role.id));
  for (const role of registry.roles) {
    const { values } = frontmatterOf(fileOf(role.id).content);
    if (long.has(role.id)) assert.equal(values.autoCompactWindow, '150000', `${role.id}: autoCompactWindow`);
    else assert.equal(values.autoCompactWindow, undefined, `${role.id}: no autoCompactWindow`);
  }
  for (const { path, content } of agentFiles('agents', 'opencode')) assert.doesNotMatch(content, /autoCompactWindow/, `${path}: no Claude field`);
  for (const { path, content } of agentFiles('agents', 'claude', undefined, { pinAlias: false })) assert.doesNotMatch(content, /autoCompactWindow/, `${path}: the generic copy carries none`);
});

test('other harnesses get no tools allowlist and no Claude tool names', () => {
  const others = [
    ...agentFiles('agents', 'opencode'),
    ...agentFiles('agents', 'kilo'),
    ...agentFiles('agents', 'claude', undefined, { pinAlias: false }),
  ];
  for (const { path, content } of others) {
    const { values } = frontmatterOf(content);
    assert.equal(values.tools, undefined, `${path}: no tools allowlist`);
    assert.doesNotMatch(content, /mcp__serena|mcp__mempalace/, `${path}: no Claude server names`);
  }
});
