// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// S5 (tests/fixtures/no-prose-regex.json): the path words that make a risk and an area are data. The English defaults live in
// registries/risk-areas.json (schemas/risk-areas.schema.json); a project adds its own words in .orchestrator/risk-areas.json
// (schemas/risk-areas-project.schema.json). Defaults always apply: a project file only ADDS words, and a file that does not
// fit reads as no file (fail-closed).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validate } from './schema-validator.mjs';
import { areaOfPath, areaOfPaths, isRiskPath, loadProjectRiskAreas, pathWords, useProjectRiskAreas } from '../lib/risk-paths.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const REGISTRY = read('registries/risk-areas.json');
const SCHEMA = read('schemas/risk-areas.schema.json');
const PROJECT_SCHEMA = read('schemas/risk-areas-project.schema.json');

// The module keeps the project's words for the process: every test that sets them clears them when it ends.
function clearAfter(t) {
  t.after(() => useProjectRiskAreas(join(tmpdir(), 'risk-areas-no-project-here')));
}

async function projectWith(t, content) {
  const root = await mkdtemp(join(tmpdir(), 'risk-areas-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  if (content !== null) {
    await mkdir(join(root, '.orchestrator'), { recursive: true });
    await writeFile(join(root, '.orchestrator', 'risk-areas.json'), content);
  }
  return root;
}

test('the registry fits its schema, and every area of the default set is listed', () => {
  assert.deepEqual(validate(SCHEMA, REGISTRY), []);
  assert.deepEqual(REGISTRY.areas.map((entry) => entry.area), ['schema-migration', 'payments', 'refund', 'auth', 'security']);
  // The security words that derive risk are also security-area words: the area is the wider list.
  const security = REGISTRY.areas.find((entry) => entry.area === 'security').words;
  for (const word of REGISTRY.security_words) assert.ok(security.includes(word), `${word} is a security-area word`);
});

test('the default words read as they did in code: the registry is the only word list', () => {
  const source = readFileSync(join(ROOT, 'lib', 'risk-paths.mjs'), 'utf8');
  for (const word of ['payments', 'refund', 'authenticat', 'sanitiz']) assert.equal(source.includes(`'${word}`), false, `${word} is not a literal of the code`);
  assert.equal(areaOfPath('src/billing/Invoice.ts'), 'payments');
  assert.equal(areaOfPath('db/migrations/20261203_add_refund_table.sql'), 'schema-migration');
  assert.equal(areaOfPath('src/auth/session.ts'), 'auth');
  assert.equal(areaOfPath('src/AuthenticationService.ts'), 'auth');
  assert.equal(areaOfPath('lib/csrf.mjs'), 'security');
  assert.equal(areaOfPath('docs/auth.md'), null, 'documents are never an area');
  assert.equal(isRiskPath('src/payments/charge.ts'), true);
  assert.equal(areaOfPaths([]), 'none');
});

test('a project adds its own words: an area word and a risk word, and the defaults still apply', async (t) => {
  clearAfter(t);
  const project = await projectWith(t, JSON.stringify({ risk_words: ['zahlung'], areas: { payments: ['rechnung'] } }));
  const state = useProjectRiskAreas(project);
  assert.equal(state.state, 'valid');
  assert.equal(areaOfPath('src/rechnung/Beleg.ts'), 'payments', 'the project area word');
  assert.equal(isRiskPath('src/zahlung/Konto.ts'), true, 'the project risk word');
  assert.equal(areaOfPath('src/auth/session.ts'), 'auth', 'a default still applies');
  assert.equal(isRiskPath('src/payments/charge.ts'), true, 'a default still applies');
});

test('the project words end with the project: without the file the defaults are all there is', async (t) => {
  clearAfter(t);
  const project = await projectWith(t, JSON.stringify({ risk_words: ['zahlung'] }));
  useProjectRiskAreas(project);
  assert.equal(isRiskPath('src/zahlung/Konto.ts'), true);
  const none = await projectWith(t, null);
  assert.equal(useProjectRiskAreas(none).state, 'absent');
  assert.equal(isRiskPath('src/zahlung/Konto.ts'), false);
  clearAfter(t);
  assert.equal(areaOfPath('src/billing/Invoice.ts'), 'payments', 'the defaults stay');
});

test('a project file that does not fit reads as no file: the defaults apply, nothing is removed', async (t) => {
  clearAfter(t);
  const broken = await projectWith(t, '{ not json');
  assert.equal(useProjectRiskAreas(broken).state, 'malformed');
  assert.equal(areaOfPath('src/billing/Invoice.ts'), 'payments');
  const removes = await projectWith(t, JSON.stringify({ remove: ['auth'], areas: { auth: [] } }));
  assert.equal(useProjectRiskAreas(removes).state, 'malformed', 'an unknown key is not a word list');
  assert.equal(areaOfPath('src/auth/session.ts'), 'auth', 'the default auth area is not removed');
  const unknownArea = await projectWith(t, JSON.stringify({ areas: { weather: ['rain'] } }));
  assert.equal(useProjectRiskAreas(unknownArea).state, 'malformed', 'only areas of the registry take words');
});

test('a project word is a whole word of a path, lower-cased, letters and digits only', async (t) => {
  clearAfter(t);
  const project = await projectWith(t, JSON.stringify({ risk_words: ['Zahlung', 'bad word', 'x'.repeat(60)] }));
  const state = useProjectRiskAreas(project);
  assert.equal(state.state, 'valid');
  assert.ok(state.warnings.length >= 2, 'a word with a space and a long word are ignored with a warning');
  assert.equal(isRiskPath('src/zahlung/Konto.ts'), true);
  assert.equal(isRiskPath('src/zahlungen/Konto.ts'), false, 'never a substring');
});

test('path words read letters beyond ASCII: a project word in another script is a word of a path', async (t) => {
  assert.deepEqual(pathWords('src/Plată_Factură.ts'), ['src', 'plată', 'factură', 'ts']);
  clearAfter(t);
  const project = await projectWith(t, JSON.stringify({ risk_words: ['plată'] }));
  useProjectRiskAreas(project);
  assert.equal(isRiskPath('src/plată/Card.ts'), true);
});

test('the project schema accepts the file shape and nothing else', () => {
  assert.deepEqual(validate(PROJECT_SCHEMA, { risk_words: ['zahlung'], areas: { payments: ['rechnung'] } }), []);
  assert.notDeepEqual(validate(PROJECT_SCHEMA, { remove: ['auth'] }), []);
  assert.notDeepEqual(validate(PROJECT_SCHEMA, { areas: { payments: 'rechnung' } }), []);
});

test('a project with no risk file is absent: no words are read', async (t) => {
  const root = await projectWith(t, null);
  assert.equal(loadProjectRiskAreas(root).state, 'absent');
});
