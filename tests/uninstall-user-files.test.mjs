// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Uninstall leaves the folders the user made, and settings.json keeps the user's layout.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';

import {applyInstallation, uninstallInstallation} from '../lib/installation.mjs';
import {filesUnder, sandbox} from './install-fixture.mjs';

test('empty folders the user made stay; folders the install made go', async (t) => {
  const box = await sandbox(t);
  await mkdir(join(box.project, '.claude', 'commands'), {recursive: true});
  await mkdir(join(box.home, '.agents', 'skills'), {recursive: true});
  await applyInstallation(box.options());
  await applyInstallation(box.options());
  await uninstallInstallation(box.options());
  assert.deepEqual(await readdir(box.project), ['.claude']);
  assert.deepEqual(await readdir(join(box.project, '.claude')), ['commands']);
  assert.deepEqual(await readdir(join(box.project, '.claude', 'commands')), []);
  assert.deepEqual(await readdir(join(box.home, '.agents', 'skills')), []);
});

const user = {permissions: {allow: ['Bash(ls)']}, hooks: {Stop: [{hooks: [{type: 'command', command: 'true'}]}]}};
const LAYOUTS = {
  'four spaces, no final newline': JSON.stringify(user, null, 4),
  tabs: `${JSON.stringify(user, null, '\t')}\n`,
  'CRLF line ends': `${JSON.stringify(user, null, 2)}\n`.replaceAll('\n', '\r\n'),
  'one line': JSON.stringify(user),
};

for (const [layout, text] of Object.entries(LAYOUTS)) {
  test(`settings.json keeps ${layout}`, async (t) => {
    const box = await sandbox(t);
    const settings = join(box.project, '.claude', 'settings.json');
    await mkdir(join(box.project, '.claude'));
    await writeFile(settings, text);
    await applyInstallation(box.options());
    const installed = await readFile(settings, 'utf8');
    assert.notEqual(installed, text);
    assert.equal(installed.endsWith('\n'), text.endsWith('\n'));
    await uninstallInstallation(box.options());
    assert.equal(await readFile(settings, 'utf8'), text);
    assert.deepEqual(await filesUnder(box.project), ['.claude/settings.json']);
  });
}
