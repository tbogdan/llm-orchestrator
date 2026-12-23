// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The ledger holds the user's prompts: its .gitignore is repaired when it does not ignore everything.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { gateBench } from './fixtures/gate-bench.mjs';

test('a ledger .gitignore that lets files through is repaired and keeps its lines; a complete one is left alone', async (t) => {
  for (const [text, kept] of [['', false], ['# nothing\n', false], ['sessions/\n', false], ['*\n!request-*.md\n', false], ['*', true], ['# mine\n*\r\n', true]]) {
    const s = await gateBench(t);
    await rm(join(s.project, '.git'), { recursive: true });
    execFileSync('git', ['init', '-q', s.project]);
    await mkdir(s.ledger);
    const file = join(s.ledger, '.gitignore');
    await writeFile(file, text);
    await s.prompt('fix it');
    await s.run('start --type BUG_FIX --shards 1');
    assert.equal(await s.request(), 'fix it');
    assert.equal(execFileSync('git', ['-C', s.project, 'status', '--porcelain', '-uall'], { encoding: 'utf8' }), '', JSON.stringify(text));
    const after = await readFile(file, 'utf8');
    if (kept) assert.equal(after, text);
    else assert.ok(after.startsWith(text));
  }
});
