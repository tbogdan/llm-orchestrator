// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * D7-1: the docs state what the gate does when a subagent is resumed, and name the OPS run type. policies/dispatch.md and
 * docs/REFERENCE.md must each say that a resume with no review or complaint in between is mid-work (the exception: it is not
 * a fix round and is not counted), that a `SendMessage` resumes by name as well as by id, and what an OPS run is.
 * Same style as tests/coherence.test.mjs: read the files, and name the file and the missing statement on failure.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (relative) => readFileSync(root + relative, 'utf8');
const DOCS = ['policies/dispatch.md', 'docs/REFERENCE.md'];

// Each statement is a sentence the docs must carry, found as a regex over a single line of the file.
const STATEMENTS = {
  'the mid-work resume exception (a resume with no review or complaint in between is no fix round and is not counted)':
    /mid-work/i,
  'resume by name (a SendMessage resumes a subagent by the name it was started with, as well as by id)':
    /(resum[^\n]{0,120}\bnames?\b|\bnames?\b[^\n]{0,120}resum)/i,
  'the OPS run type (ssh, server and deploy work, with a pre-check and a rollback)':
    /\bOPS\b[^\n]*(run|type)|(run|type)[^\n]*\bOPS\b/,
};

for (const [statement, pattern] of Object.entries(STATEMENTS)) {
  test(`D7-1: policies/dispatch.md and docs/REFERENCE.md both state ${statement}`, () => {
    const missing = DOCS.filter((file) => !read(file).split('\n').some((line) => pattern.test(line)));
    assert.deepEqual(missing, [], `${missing.join(' and ')} must state ${statement}`);
  });
}

test('D7-1: the OPS run type is described with what makes it one: --pre and --rollback', () => {
  for (const file of DOCS) {
    const lines = read(file).split('\n').filter((line) => /\bOPS\b/.test(line));
    assert.equal(lines.length >= 1, true, `${file} never names an OPS run`);
    const text = lines.join('\n');
    assert.match(text, /--pre/, `${file}: the OPS lines name no --pre`);
    assert.match(text, /--rollback/, `${file}: the OPS lines name no --rollback`);
  }
});
