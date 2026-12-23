// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// What the registry asks a user to install runs on the oldest Node the package allows, and plugin sources are commits.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const tools = read('registries/preferred-tools.json').tools;

test('Sequential Thinking is pinned to the version that runs on the package\'s oldest Node', () => {
  const tool = tools.find(({id}) => id === 'sequential-thinking');
  const oldest = Number(/\d+/.exec(read('package.json').engines.node)[0]);
  for (const prerequisite of tool.prerequisites) assert.ok(Number(/Node\.js (\d+)/.exec(prerequisite)[1]) <= oldest, prerequisite);
  const versions = [...JSON.stringify(tool).matchAll(/server-sequential-thinking@([\d.]+)/g)].map(([, version]) => version);
  assert.ok(versions.length >= 5);
  // 2.x declares `engines.node >=24` (npm registry, 2026-12-22); 1.0.0 declares none and was run on Node 22.
  assert.deepEqual([...new Set(versions)], ['1.0.0']);
});

test('a plugin marketplace is added at a commit, or says why it cannot be', () => {
  const tags = [];
  const written = [];
  let pinned = 0;
  for (const tool of tools) {
    for (const own of Object.values(tool.install_steps ?? {})) {
      for (const entry of Array.isArray(own) ? own : own.commands ?? []) {
        const command = entry.command ?? entry;
        const found = /plugin marketplace add ([^\s`]+)(?: --ref (\S+))?/.exec(command);
        if (!found || entry.unpinned) continue;
        if (/^[0-9a-f]{40}$/.test(found[2] ?? found[1].split('#')[1] ?? '')) pinned += 1;
        else tags.push(command);
      }
    }
    if (/marketplace add [^\s`]+#[a-z-]*v\d+\./.test(tool.install ?? '')) written.push(tool.id);
  }
  assert.deepEqual(tags, []);
  // The text a person reads names a commit too.
  assert.deepEqual(written, []);
  assert.ok(pinned >= 8);
});
