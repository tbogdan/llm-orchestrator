// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Every file the installed SKILL.md and policies link to is part of the installed copy.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {access, readFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {applyInstallation} from '../lib/installation.mjs';
import {filesUnder, sandbox} from './install-fixture.mjs';

test('the links of an installed copy resolve inside it', async (t) => {
  const box = await sandbox(t);
  await applyInstallation(box.options({packageRoot: resolve(fileURLToPath(new URL('..', import.meta.url)))}));
  const sources = (await filesUnder(box.runtime)).filter((path) => path === 'SKILL.md' || path === 'protocol.md' || /^(policies|workflows)\/.*\.md$/.test(path));
  assert.ok(sources.length > 10);
  const broken = [];
  let links = 0;
  for (const source of sources) {
    const text = await readFile(join(box.runtime, source), 'utf8');
    // A link target that is one word: the checklist also shows bracket pairs as examples, which are no links.
    for (const [, target] of text.matchAll(/\]\(([^()\s[\]]+)\)/g)) {
      const path = target.split('#')[0];
      if (!path || path.includes(':')) continue;
      links += 1;
      const absolute = resolve(box.runtime, dirname(source), path);
      if (!absolute.startsWith(box.runtime) || !await access(absolute).then(() => true, () => false)) broken.push(`${source} -> ${target}`);
    }
  }
  assert.ok(links > 50);
  assert.deepEqual(broken, []);
});
