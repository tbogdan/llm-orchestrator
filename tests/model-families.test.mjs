// The model families a harness names by alias are read from one place (lib/model-families.mjs, from
// models/harness-models.json and the registry): no script carries a literal alias list, and a changed alias table flows
// through every reader.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { aliasTarget } from '../lib/writer-model.mjs';
import { ALIAS_HARNESS as H, aliasNames, aliasPattern, aliasTable, bottomFamily, familiesByTier, familyOf, familyTier, isFirstParty, isFrontierName, lowerFamily, topFamily } from '../lib/model-families.mjs';
import { aliasOf, isFirstParty as aliasesFirstParty } from '../lib/model-aliases.mjs';
import { agentFiles } from '../adapters/agents.mjs';
import { familyOf as decisionsFamilyOf, families } from '../lib/decisions.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const committed = JSON.parse(readFileSync(join(root, 'models/harness-models.json'), 'utf8')).claude.aliases;

function mapWith(aliases) {
  const file = join(mkdtempSync(join(tmpdir(), 'families-')), 'map.json');
  writeFileSync(file, JSON.stringify({ claude: { aliases } }));
  return { LLM_ORCHESTRATOR_MODEL_MAP: file };
}

test('the alias set is the key set of claude.aliases in models/harness-models.json', () => {
  assert.deepEqual(aliasNames({}, H), Object.keys(committed));
  assert.deepEqual(families({}, H), Object.keys(committed));
});

test('families come out in tier order, from the registry through the id each alias runs', () => {
  const order = familiesByTier({}, H);
  assert.deepEqual([...order].sort(), [...aliasNames({}, H)].sort());
  assert.equal(familyTier(topFamily({}, H), {}, H), 'F');
  assert.equal(familyTier(bottomFamily({}, H), {}, H), 'W');
  const lower = lowerFamily(topFamily({}, H), null, {}, H);
  assert.ok(lower && order.indexOf(lower) < order.indexOf(topFamily({}, H)));
  assert.equal(lowerFamily(topFamily({}, H), [bottomFamily({}, H)], {}, H), bottomFamily({}, H));
  assert.equal(lowerFamily(bottomFamily({}, H), null, {}, H), null);
});

test('a changed alias table flows through every reader', () => {
  const env = mapWith({ small: 'claude-haiku-5-5', large: 'claude-fable-5-2' });
  assert.deepEqual(aliasNames(env, H).filter((name) => ['small', 'large'].includes(name)), ['small', 'large']);
  assert.equal(topFamily(env, H), 'large');
  assert.equal(lowerFamily('large', null, env, H), aliasNames(env, H).includes('opus') ? 'opus' : 'small');
  assert.equal(familyOf('my-large-model', env, H), 'large');
  assert.equal(decisionsFamilyOf('my-large-model', env, H), 'large');
  assert.equal(aliasTarget('large', env, H), 'claude-fable-5-2');
  assert.equal(aliasTarget('small', env, H), 'claude-haiku-5-5');
  assert.ok(aliasPattern(env, H).test('xx-small-yy'));
  assert.equal(isFrontierName('large-thing', env, H), true, 'the top tier alias of the changed table is a frontier name');
  assert.equal(isFrontierName('small-thing', env, H), false);
});

test('a map that names no aliases adds none, and a value that is no alias resolves to nothing', () => {
  const env = mapWith(undefined);
  const none = { ...env };
  // The committed table is the Claude Code harness's own; with the override file naming none, nothing is added to it.
  assert.deepEqual(aliasNames(none, H), Object.keys(committed));
  assert.equal(aliasTarget('nope', none, H), null);
  assert.equal(familyOf(null, none, H), null);
  assert.equal(aliasOf('gpt-6-2-sol', {}, H), null);
});

test('a frontier model name is read from the registry tier F models', () => {
  assert.ok(isFrontierName('claude-fable-5-2'));
  assert.ok(isFrontierName('gpt-6-2-astra'));
  assert.ok(!isFrontierName('claude-opus-5-5'));
  assert.ok(!isFrontierName(undefined));
});

test('no script carries a literal alias list: the names appear only in lib/model-families.mjs, outside comments and strings of prose', () => {
  const names = aliasNames({}, H);
  const literal = new RegExp(`['"\`](${names.join('|')})['"\`]|(${names.join('|')})\\|(${names.join('|')})`);
  const hits = [];
  for (const directory of ['lib', 'bin', 'adapters']) {
    for (const file of readdirSync(join(root, directory)).filter((name) => name.endsWith('.mjs'))) {
      if (directory === 'lib' && file === 'model-families.mjs') continue;
      const lines = readFileSync(join(root, directory, file), 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        if (literal.test(line)) hits.push(`${directory}/${file}:${index + 1}: ${line.trim().slice(0, 100)}`);
      });
    }
  }
  assert.deepEqual(hits, [], `a literal alias name outside lib/model-families.mjs:\n${hits.join('\n')}`);
});

// ---- one merge rule for alias ids (lib/writer-model.mjs reads them only through aliasTable) -----------------------------

const someAlias = () => Object.entries(committed).find(([, id]) => typeof id === 'string' && id);

test('LLM_ORCHESTRATOR_MODEL_MAP off or empty: no alias resolves from a file, the family names stay', () => {
  const [alias] = someAlias();
  for (const value of ['off', '']) {
    const env = { LLM_ORCHESTRATOR_MODEL_MAP: value };
    assert.equal(aliasTarget(alias, env, H), null, `${JSON.stringify(value)}: no id from a file`);
    assert.deepEqual(aliasNames(env, H), Object.keys(committed), `${JSON.stringify(value)}: the names stay`);
    assert.ok(Object.values(aliasTable(env, H)).every((id) => id === null));
    // The override variable still names the model an alias runs.
    assert.equal(aliasTarget(alias, { ...env, [`ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`]: 'some-model-id' }, H), 'some-model-id');
  }
  assert.equal(aliasTarget(alias, {}, H), committed[alias], 'unset: the committed map');
});

test('an environment map without claude.aliases keeps the committed ids by the same merge rule', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'families-')), 'map.json');
  writeFileSync(file, JSON.stringify({ codex: { models: [] } }));
  const env = { LLM_ORCHESTRATOR_MODEL_MAP: file };
  const [alias, id] = someAlias();
  assert.equal(aliasTarget(alias, env, H), id);
  assert.deepEqual(aliasTable(env, H), aliasTable({}, H));
});

test('one first-party check: lib/model-aliases.mjs uses the one lib/model-families.mjs holds, and the alias reader obeys it', () => {
  assert.equal(aliasesFirstParty, isFirstParty);
  assert.equal(isFirstParty({}), true);
  assert.equal(isFirstParty({ CLAUDE_CODE_USE_BEDROCK: '1' }), false);
  assert.equal(isFirstParty({ ANTHROPIC_BASE_URL: 'https://gateway.example' }), false);
  const [alias] = someAlias();
  assert.equal(aliasTarget(alias, { CLAUDE_CODE_USE_VERTEX: 'true' }, H), null);
});

test('the alias table is read only for the harness that has one: Codex, OpenCode and Kilo get the empty set', () => {
  for (const harness of ['codex', 'opencode', 'kilo']) {
    assert.deepEqual(aliasTable({}, harness), {}, harness);
    assert.deepEqual(aliasNames({}, harness), [], harness);
    assert.equal(topFamily({}, harness), null, harness);
  }
  assert.equal(topFamily({}, 'claude'), topFamily({}, H));
});

test('the harness is always named: a null or missing harness reads no alias table, resolves no alias and has no family', () => {
  const [alias] = someAlias();
  for (const harness of [null, undefined]) {
    assert.deepEqual(aliasTable({}, harness), {}, String(harness));
    assert.equal(aliasTarget(alias, {}, harness), null, String(harness));
    assert.deepEqual(familiesByTier({}, harness), [], String(harness));
    assert.equal(topFamily({}, harness), null, String(harness));
    assert.equal(bottomFamily({}, harness), null, String(harness));
    assert.equal(lowerFamily(topFamily({}, H), null, {}, harness), null, String(harness));
  }
  // The family's own registry models still give its tier.
  assert.equal(familyTier(topFamily({}, H), {}, null), familyTier(topFamily({}, H), {}, H));
});

test('the advisor pin is the top family, derived by the renderer: it follows a changed table and is absent elsewhere', () => {
  const pin = (files) => /^model:\s*(\S+)/m.exec(files.find((file) => file.path.endsWith('/advisor.md')).content)?.[1] ?? null;
  assert.equal(pin(agentFiles('agents', 'claude', undefined, { env: {} })), topFamily({}, H));
  const env = mapWith({ small: 'claude-haiku-5-5', large: 'claude-fable-5-2' });
  assert.equal(pin(agentFiles('agents', 'claude', undefined, { env })), topFamily(env, H));
  assert.equal(pin(agentFiles('agents', 'claude', undefined, { env, pinAlias: false })), null, 'the generic copy carries no pin');
  assert.equal(pin(agentFiles('agents', 'opencode', undefined, { env: {} })), null, 'no alias pin on another harness');
  assert.equal(pin(agentFiles('agents', 'kilo', undefined, { env: {}, advisorModel: 'provider/model-x' })), 'provider/model-x');
  // The committed plugin agent file is the renderer's output.
  assert.equal(pin([{ path: 'agents/advisor.md', content: readFileSync(join(root, 'agents/advisor.md'), 'utf8') }]), topFamily({}, H));
});
