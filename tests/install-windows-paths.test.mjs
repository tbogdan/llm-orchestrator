// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Windows-style runtime paths in the generated plugin and hook commands. Simulated: no Windows host runs this.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import {codexHookGroups, extractFlowGroups, FLOW_MARKER, opencodePluginFile} from '../adapters/hooks.mjs';

const WINDOWS = ['C:\\Users\\uma\\x64\\.agents\\skills\\orchestrate-core', 'D:\\7zip\\u0\\`tick`\\${HOME}\\rt', join(homedir(), 'x\\u', '1`x', 'rt')];

test('the OpenCode and Kilo plugin parses with any runtime path', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'windows-paths-'));
  t.after(() => rm(base, {recursive: true, force: true}));
  for (const [index, root] of WINDOWS.entries()) {
    for (const harness of ['opencode', 'kilo']) {
      const file = join(base, `${harness}-${index}.mjs`);
      await writeFile(file, opencodePluginFile(root, harness));
      const checked = spawnSync(process.execPath, ['--check', file], {encoding: 'utf8'});
      assert.equal(checked.status, 0, `${root}: ${checked.stderr}`);
    }
  }
  const source = opencodePluginFile(WINDOWS[0], 'kilo');
  const line = source.split('\n').find((entry) => entry.startsWith('const CLI = '));
  assert.equal(new Function('homedir', 'join', `${line}; return CLI;`)(homedir, join), `${WINDOWS[0]}/bin/llm-orchestrator.mjs`);
});

test('a Codex hook has a command cmd.exe can run', () => {
  for (const [root, start] of [[WINDOWS[0], 'C:/Users/uma/x64/'], [join(homedir(), '.agents', 'skills', 'orchestrate-core'), '%USERPROFILE%/.agents/']]) {
    for (const group of Object.values(codexHookGroups(root)).flat()) {
      for (const {command, commandWindows} of group.hooks) {
        assert.ok(command.includes('$(git rev-parse'), 'the POSIX command is as it was');
        assert.ok(commandWindows.startsWith(`node "${start}`), commandWindows);
        for (const posix of ['$', '/dev/null', ' true ', '#', '\\']) assert.ok(!commandWindows.includes(posix), `${posix} in ${commandWindows}`);
        assert.match(commandWindows, /gate --project "%CD%" --harness codex 2>NUL \|\| ver >NUL & rem /);
        assert.ok(commandWindows.endsWith(FLOW_MARKER));
      }
    }
    assert.ok(Object.keys(extractFlowGroups({hooks: codexHookGroups(root)})).length > 0);
  }
});
