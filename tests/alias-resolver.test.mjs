// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// One leaf resolver for an alias (lib/writer-model.mjs pickAlias): a valid override variable, else this machine's probe
// for the client version and provider (its entry, even a null one), else the merged alias table on a first-party
// environment only. resolveAlias (lib/model-aliases.mjs) and aliasTarget give the same model for every combination.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ALIAS_HARNESS, aliasTable, overrideKey, providerOf } from '../lib/model-families.mjs';
import * as writer from '../lib/writer-model.mjs';
import * as aliases from '../lib/model-aliases.mjs';

const VERSION = '9.9.9';

function machine({ probe }) {
  const base = mkdtempSync(join(tmpdir(), 'alias-resolver-'));
  const cli = join(base, 'claude');
  writeFileSync(cli, `#!/bin/sh\necho "${VERSION} (Claude Code)"\n`);
  chmodSync(cli, 0o755);
  const stateRoot = join(base, 'state');
  return { base, cli, stateRoot, probe };
}

test('pickAlias is the one leaf: override, probe, merged table on first party; resolveAlias and aliasTarget agree', async () => {
  assert.equal(typeof writer.pickAlias, 'function', 'lib/writer-model.mjs exports pickAlias');
  assert.equal(typeof aliases.probedAliases, 'function', 'lib/model-aliases.mjs exports probedAliases');
  const [alias, committedId] = Object.entries(aliasTable({}, ALIAS_HARNESS)).find(([, id]) => typeof id === 'string' && id);
  const mapFile = join(mkdtempSync(join(tmpdir(), 'alias-map-')), 'map.json');
  writeFileSync(mapFile, JSON.stringify({ claude: { aliases: { [alias]: 'claude-from-map-1-0' } } }));
  let seen = 0;
  for (const override of [null, 'claude-from-env-2-0', 'not a model id!']) {
    for (const map of [null, mapFile]) {
      for (const probe of ['none', 'model', 'null-entry']) {
        for (const provider of [{}, { CLAUDE_CODE_USE_BEDROCK: '1' }]) {
          const m = machine({ probe });
          const env = { CLAUDE_CODE_EXECPATH: m.cli, ...provider, ...(override ? { [overrideKey(alias)]: override } : {}), ...(map ? { LLM_ORCHESTRATOR_MODEL_MAP: map } : {}) };
          if (probe !== 'none') {
            const { mkdirSync } = await import('node:fs');
            mkdirSync(m.stateRoot, { recursive: true });
            const entry = { cliVersion: VERSION, provider: providerOf(env), probedAt: new Date().toISOString(), aliases: { [alias]: probe === 'model' ? 'claude-from-probe-3-0' : null } };
            writeFileSync(join(m.stateRoot, 'claude-model-aliases.json'), JSON.stringify({ entries: [entry] }));
          }
          const probed = await aliases.probedAliases(env, m.stateRoot);
          const resolved = await aliases.resolveAlias(alias, { env, stateRoot: m.stateRoot });
          const target = writer.aliasTarget(alias, env, ALIAS_HARNESS, probed);
          const where = JSON.stringify({ override, map: Boolean(map), probe, provider });
          assert.equal(resolved.model, target, where);
          assert.equal(writer.pickAlias(alias, { env, harness: ALIAS_HARNESS, probed }).model, target, where);
          // The order, spelled out.
          const expected = override === 'claude-from-env-2-0' ? override
            : probe === 'model' ? 'claude-from-probe-3-0'
            : probe === 'null-entry' ? null
            : provider.CLAUDE_CODE_USE_BEDROCK ? null
            : map ? 'claude-from-map-1-0' : committedId;
          assert.equal(target, expected, where);
          seen += 1;
        }
      }
    }
  }
  assert.equal(seen, 36);
});

test('pickAlias resolves nothing on a harness without an alias table, or with none named', () => {
  const [alias] = Object.entries(aliasTable({}, ALIAS_HARNESS)).find(([, id]) => typeof id === 'string' && id);
  for (const harness of [null, undefined, 'codex']) assert.equal(writer.pickAlias(alias, { env: {}, harness, probed: null }).model, null, String(harness));
});
