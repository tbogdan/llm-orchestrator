// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Shared setup for the tests of the strategy cards' outcome, tags, extension and text: a temp project with its own state
// root (tests/dispatch-fixture.mjs), three cards that three phases of a BUG_FIX run inject, and the steps of a run through
// the real commands. Not a test file.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { noteStart, readDecisions } from '../lib/decisions.mjs';
import { sessionKey } from '../lib/request-file.mjs';
import { addStrategy, listStrategies, projectScope, showStrategy } from '../lib/strategy-store.mjs';
import { fixture } from './dispatch-fixture.mjs';

export const BODY = `## When
- A cache lock is held across a remote call.

## Steps
1. Take the lock after the call returns.

## Verify
- Run the concurrency test twice.
`;

/** One card for each of three phases: the tags are from the vocabulary and no two cards share one. */
export const SEATS = {
  hypothesis: { phase: 'hypothesis', role: 'backend-fixer', tags: 'cache,locking', title: 'Lock scope' },
  reproduce: { phase: 'reproduce', role: 'test-engineer', tags: 'logging,config', title: 'Log setup' },
  review: { phase: 'review', role: 'code-reviewer', tags: 'docker,ci', title: 'Image review' },
};

export const signatureArgs = ({ type = 'BUG_FIX', phase, area = null, tags = null }) => [
  '--task-type', type, '--phase', phase, ...(area ? ['--area', area] : []), ...(tags ? ['--tags', tags] : [])];

/** The first line of a run command is one JSON object, whatever notes follow it. */
export const firstLine = (result) => JSON.parse(result.stdout.split('\n')[0]);

export async function cardFixture(t) {
  const f = await fixture(t);
  let files = 0;
  const base = { stateRoot: f.state, project: f.project };

  f.directory = (scope = projectScope(f.project)) => join(f.state, 'strategies', scope);
  f.index = (scope) => readFile(join(f.directory(scope), 'index.json'), 'utf8');
  f.cards = async () => (await listStrategies(base));
  f.card = (id) => showStrategy({ ...base, id });
  f.counters = async (id) => {
    const { uses, helpful, harmful } = await f.card(id);
    return { uses, helpful, harmful };
  };

  /** Stores a card in process. */
  f.store = async ({ type = 'BUG_FIX', phase, area = 'none', tags, title, body = BODY, scope }) => (await addStrategy({
    ...base, scope, title, body, signature: { task_type: type, phase, area, tags: tags.split(',') },
  })).id;
  /** The card of one seat of `SEATS`. */
  f.seat = (name, extra = {}) => f.store({ ...SEATS[name], ...extra });
  /** Changes a stored index entry by hand, as a card written by an older version would read. */
  f.patch = async (id, change, scope) => {
    const index = JSON.parse(await f.index(scope));
    Object.assign(index.cards.find((card) => card.id === id), change);
    await writeFile(join(f.directory(scope), 'index.json'), JSON.stringify(index));
  };

  f.strategy = (...args) => f.run('strategy.mjs', [...args, '--project', f.project]);
  /** `strategy add` through the CLI, the body from a file. */
  f.add = async ({ body = BODY, title, ...signature }, ...flags) => {
    const file = join(f.base, `card-${files += 1}.md`);
    await writeFile(file, body);
    return f.strategy('add', ...signatureArgs(signature), '--title', title, '--file', file, ...flags);
  };

  f.rows = async (kind) => (await readDecisions(f.project)).filter((entry) => entry.kind === kind);
  f.outcomes = async () => (await f.rows('card_outcome')).map(({ card, result, by }) => ({ card, result, by }));

  f.open = () => {
    const result = f.run('run.mjs', ['start', '--type', 'BUG_FIX', '--shards', '3']);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  f.close = (env) => f.run('run.mjs', ['close'], env);

  f.brief = (args) => f.run('dispatch.mjs', [...args, '--harness', 'claude', '--project', f.project]);
  /**
   * One real dispatch of a seat, and its start as the gate records it. `card` is the id the brief must carry (null: none);
   * a setup that injects another card fails here, not in the assertion of the test.
   */
  f.send = async (name, card, { start = true, tags } = {}) => {
    const seat = { ...SEATS[name], ...(tags ? { tags } : {}) };
    const result = f.brief([...signatureArgs({ ...seat, area: 'none' }), '--role', seat.role]);
    assert.equal(result.status, 0, result.stderr);
    if (card) assert.ok(result.stdout.includes(`--- strategy card ${card} ---`), `setup: ${card} is injected\n${result.stdout}`);
    else assert.ok(!result.stdout.includes('--- strategy card '), `setup: no card is injected\n${result.stdout}`);
    const row = (await f.rows('dispatch')).at(-1);
    if (start) await noteStart(f.project, row.id, { session: sessionKey(f.session) });
    return { row, text: result.stdout };
  };

  /** A verdict recorded by command; `worst` null leaves the rank out. */
  f.verdict = (verdict, worst = null) => {
    const result = f.run('review.mjs', ['record', '--verdict', verdict, ...(worst ? ['--worst', worst] : [])]);
    assert.equal(result.status, 0, result.stderr);
  };
  return f;
}
