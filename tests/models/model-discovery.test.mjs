import '../state-preload.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';

const script = new URL('../../bin/discover-models.mjs', import.meta.url);

// The config-directory overrides of the developer's own shell must not steer a test.
function cleanEnvironment(environment = {}) {
  const env = { ...process.env };
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME']) delete env[key];
  return { ...env, ...environment };
}

function run(args, environment = {}) {
  return spawnSync(process.execPath, [script.pathname, ...args], {
    encoding: 'utf8',
    env: cleanEnvironment(environment),
  });
}

function runAsync(args, environment = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script.pathname, ...args], {
      env: cleanEnvironment(environment),
      stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('exit', (code) => resolve(code));
  });
}

async function withTempDirectory(callback) {
  const directory = await mkdtemp(join(tmpdir(), 'events-model-discovery-'));
  try {
    return await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function snapshot(overrides = {}) {
  return {
    schema_version: 1,
    harness: 'codex',
    observed_at: '2026-09-22T10:00:00.000Z',
    source: 'active-session-picker',
    status: 'available',
    models: [{
      id: 'gpt-5.6-terra',
      provider: 'openai',
      efforts: ['medium'],
      availability: 'exposed',
      source: 'active-session-picker',
    }],
    limitations: [],
    ...overrides,
  };
}

test('deduplicates models by retaining the strongest evidence record intact', async () => {
  await withTempDirectory(async (directory) => {
    const input = join(directory, 'snapshot.json');
    const output = join(directory, 'result.json');
    await writeFile(input, JSON.stringify(snapshot({
      models: [
        ...snapshot().models,
        { id: 'gpt-5.6-terra', provider: 'openai', efforts: ['high'], availability: 'verified', source: 'runtime-inventory' },
      ],
    })));

    const result = run(['--harness', 'codex', '--input', input, '--output', output]);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), snapshot({
      models: [{
        id: 'gpt-5.6-terra',
        provider: 'openai',
        efforts: ['high'],
        availability: 'verified',
        source: 'runtime-inventory',
      }],
    }));
  });
});

test('rejects equal-strength duplicate model records with conflicting provenance', async () => {
  await withTempDirectory(async (directory) => {
    const input = join(directory, 'snapshot.json');
    await writeFile(input, JSON.stringify(snapshot({
      models: [
        ...snapshot().models,
        { id: 'gpt-5.6-terra', provider: 'openai', efforts: ['high'], availability: 'exposed', source: 'tool-inventory' },
      ],
    })));

    const result = run(['--harness', 'codex', '--input', input]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /equal-strength/i);
  });
});

test('rejects an input snapshot for another harness', async () => {
  await withTempDirectory(async (directory) => {
    const input = join(directory, 'snapshot.json');
    await writeFile(input, JSON.stringify(snapshot({ harness: 'claude' })));

    const result = run(['--harness', 'codex', '--input', input]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /harness/i);
  });
});

test('the error of a wrong snapshot names the help that shows the format', async () => {
  await withTempDirectory(async (directory) => {
    const input = join(directory, 'snapshot.json');
    const [model] = snapshot().models;
    const wrong = {
      'no JSON': ['the models', /could not be read as JSON/],
      'a list': ['[]', /must be an object/],
      'a missing field': [JSON.stringify({ ...snapshot(), source: undefined }), /missing source/],
      'an unexpected field': [JSON.stringify(snapshot({ note: 'x' })), /unexpected field/],
      'a wrong version': [JSON.stringify(snapshot({ schema_version: 2 })), /schema_version/],
      'another harness': [JSON.stringify(snapshot({ harness: 'claude' })), /harness does not match/],
      'a wrong model': [JSON.stringify(snapshot({ models: [{ ...model, availability: 'here' }] })), /availability is invalid/],
      'two records of one model that disagree': [JSON.stringify(snapshot({ models: [model, { ...model, source: 'tool-inventory' }] })), /equal-strength/i],
    };
    for (const [name, [text, reason]] of Object.entries(wrong)) {
      await writeFile(input, text);
      const result = run(['--harness', 'codex', '--input', input]);
      assert.equal(result.status, 1, name);
      assert.match(result.stderr, reason, name);
      assert.match(result.stderr, /`models discover --help`/, name);
    }
  });
});

test('rejects an unsupported harness before performing discovery', () => {
  const result = run(['--harness', 'unlisted-runtime']);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /supported --harness/i);
});

test('rejects arbitrary fields that could forward a secret', async () => {
  await withTempDirectory(async (directory) => {
    const input = join(directory, 'snapshot.json');
    await writeFile(input, JSON.stringify(snapshot({ api_key: 'sk-not-forwarded' })));

    const result = run(['--harness', 'codex', '--input', input]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unexpected field/i);
    assert.doesNotMatch(result.stdout + result.stderr, /sk-not-forwarded/);
  });
});

test('preserves an empty effort list as unknown rather than inferring every effort', async () => {
  await withTempDirectory(async (directory) => {
    const input = join(directory, 'snapshot.json');
    await writeFile(input, JSON.stringify(snapshot({
      models: [{
        id: 'gpt-5.6-luna',
        provider: 'openai',
        efforts: [],
        availability: 'configured',
        source: 'active-session-picker',
      }],
    })));

    const result = run(['--harness', 'codex', '--input', input]);

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).models[0].efforts, []);
  });
});

test('rejects a status that conflicts with its model evidence', async () => {
  await withTempDirectory(async (directory) => {
    const unavailable = join(directory, 'unavailable.json');
    const emptyAvailable = join(directory, 'empty-available.json');
    await writeFile(unavailable, JSON.stringify(snapshot({ status: 'unavailable' })));
    await writeFile(emptyAvailable, JSON.stringify(snapshot({ models: [] })));

    const unavailableResult = run(['--harness', 'codex', '--input', unavailable]);
    const emptyAvailableResult = run(['--harness', 'codex', '--input', emptyAvailable]);

    assert.notEqual(unavailableResult.status, 0);
    assert.match(unavailableResult.stderr, /unavailable.*models/i);
    assert.notEqual(emptyAvailableResult.status, 0);
    assert.match(emptyAvailableResult.stderr, /available.*model/i);
  });
});

test('rejects non-RFC3339 timestamps and snapshots above the model limit', async () => {
  await withTempDirectory(async (directory) => {
    const badTimestamp = join(directory, 'timestamp.json');
    const tooManyModels = join(directory, 'models.json');
    await writeFile(badTimestamp, JSON.stringify(snapshot({ observed_at: '2026-09-22' })));
    await writeFile(tooManyModels, JSON.stringify(snapshot({
      models: Array.from({ length: 513 }, (_, index) => ({
        id: `model-${index}`,
        provider: 'openai',
        efforts: [],
        availability: 'exposed',
        source: 'active-session-picker',
      })),
    })));

    const timestampResult = run(['--harness', 'codex', '--input', badTimestamp]);
    const modelsResult = run(['--harness', 'codex', '--input', tooManyModels]);

    assert.notEqual(timestampResult.status, 0);
    assert.match(timestampResult.stderr, /RFC3339/i);
    assert.notEqual(modelsResult.status, 0);
    assert.match(modelsResult.stderr, /model limit/i);
  });
});

test('returns unavailable for native OpenCode discovery when no executable is on PATH', () => {
  const result = run(['--harness', 'opencode', '--native'], { PATH: '' });

  assert.equal(result.status, 0, result.stderr);
  const inventory = JSON.parse(result.stdout);
  assert.equal(inventory.status, 'unavailable');
  assert.deepEqual(inventory.models, []);
  assert.match(inventory.limitations.join(' '), /not found/i);
});

test('does not expose bare native OpenCode catalog identifiers as selectable models', async () => {
  await withTempDirectory(async (directory) => {
    const executable = join(directory, 'opencode');
    await writeFile(executable, '#!/bin/sh\nif [ "$2" = "--help" ]; then exit 0; fi\nprintf "public-provider/public-model\\n"\n');
    await chmod(executable, 0o700);

    const result = run(['--harness', 'opencode', '--native'], { PATH: directory });

    assert.equal(result.status, 0, result.stderr);
    const inventory = JSON.parse(result.stdout);
    assert.equal(inventory.status, 'unknown');
    assert.deepEqual(inventory.models, []);
    assert.match(inventory.limitations.join(' '), /does not prove/i);
  });
});

test('preserves an existing output and rejects a second publication', async () => {
  await withTempDirectory(async (directory) => {
    const output = join(directory, 'inventory.json');
    const existing = '{"existing":true}\n';
    await writeFile(output, existing);

    const result = run(['--harness', 'codex', '--output', output]);

    assert.notEqual(result.status, 0);
    assert.equal(await readFile(output, 'utf8'), existing);
  });
});

test('allows only one concurrent publication to a new output path', async () => {
  await withTempDirectory(async (directory) => {
    const output = join(directory, 'inventory.json');
    const results = await Promise.all([
      runAsync(['--harness', 'codex', '--output', output]),
      runAsync(['--harness', 'codex', '--output', output]),
    ]);

    assert.equal(results.filter((code) => code === 0).length, 1);
    assert.equal(JSON.parse(await readFile(output, 'utf8')).harness, 'codex');
  });
});

test('rejects a nonregular input path', async () => {
  await withTempDirectory(async (directory) => {
    const result = run(['--harness', 'codex', '--input', directory]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /regular file/i);
  });
});

test('rejects a FIFO without blocking before the regular-file check', { skip: process.platform === 'win32' }, async () => {
  await withTempDirectory(async (directory) => {
    const fifo = join(directory, 'snapshot.fifo');
    const creation = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
    assert.equal(creation.status, 0, creation.stderr);

    const result = run(['--harness', 'codex', '--input', fifo]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /regular file/i);
  });
});

test('rejects an input file above the byte limit before parsing it', async () => {
  await withTempDirectory(async (directory) => {
    const input = join(directory, 'oversized.json');
    await writeFile(input, ' '.repeat(1024 * 1024 + 1));

    const result = run(['--harness', 'codex', '--input', input]);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /byte limit/i);
  });
});

test('fails closed when native discovery is requested for a harness without a supported native listing', () => {
  const result = run(['--harness', 'kilo', '--native']);

  assert.equal(result.status, 0, result.stderr);
  const inventory = JSON.parse(result.stdout);
  assert.equal(inventory.status, 'unknown');
  assert.deepEqual(inventory.models, []);
  assert.match(inventory.limitations.join(' '), /snapshot/i);
});

// ---------------------------------------------------------------------------
// Read-only config discovery (--config), always against a temp --home
// ---------------------------------------------------------------------------
const PLANTED = ['sk-ant-PLANTED0001secret', 'PLANTED-bearer-0002', 'PLANTED-apikey-0003', 'PLANTED-header-0004', 'PLANTED-helper-0005'];

async function withHome(files, callback) {
  const { mkdir } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  return withTempDirectory(async (home) => {
    for (const [relative, contents] of Object.entries(files)) {
      await mkdir(dirname(join(home, relative)), { recursive: true });
      await writeFile(join(home, relative), typeof contents === 'string' ? contents : JSON.stringify(contents));
    }
    return callback(home);
  });
}

function assertConfigured(result, harness) {
  assert.equal(result.status, 0, result.stderr);
  for (const secret of PLANTED) assert.ok(!(result.stdout + result.stderr).includes(secret), `leaked ${secret}`);
  const inventory = JSON.parse(result.stdout);
  assert.equal(inventory.harness, harness);
  assert.equal(inventory.status, 'unknown', 'configuration alone never proves availability');
  assert.match(inventory.limitations.join(' '), /does not prove/i);
  for (const model of inventory.models) {
    assert.equal(model.availability, 'configured', `${model.id} must be configured, not exposed or verified`);
    assert.match(model.source, /^~\//, `${model.id} records the file it came from, home-relative`);
  }
  return inventory;
}

test('config discovery reads Claude Code model fields only', async () => {
  await withHome({
    '.claude/settings.json': {
      model: 'claude-opus-5-5[1m]',
      availableModels: ['claude-sonnet-5', 'opus'],
      apiKeyHelper: PLANTED[4],
      env: { ANTHROPIC_DEFAULT_SONNET_MODEL: 'us.anthropic.claude-sonnet-5-v1:0', ANTHROPIC_AUTH_TOKEN: PLANTED[0], ANTHROPIC_CUSTOM_HEADERS: PLANTED[3] },
    },
  }, async (home) => {
    const inventory = assertConfigured(run(['--harness', 'claude', '--config', '--home', home]), 'claude');
    assert.deepEqual(inventory.models.map((model) => model.id), ['claude-opus-5-5[1m]', 'claude-sonnet-5', 'opus', 'us.anthropic.claude-sonnet-5-v1:0']);
    assert.ok(inventory.models.every((model) => model.source === '~/.claude/settings.json' && model.efforts.length === 0));
  });
});

test('config discovery reads the Codex config model and the models cache with its efforts', async () => {
  await withHome({
    '.codex/config.toml': [
      '# comment', 'model = "gpt-6-sol"  # trailing', 'model_reasoning_effort = "high"', `experimental_bearer_token = "${PLANTED[1]}"`,
      '[profiles.fast]', "model = 'gpt-6-luna'", '[model_providers.custom]', `env_key = "${PLANTED[2]}"`, 'name = "model = \\"not-a-model\\""',
      '[mcp_servers.x]', 'model = "not-a-codex-model"',
    ].join('\n'),
    '.codex/models_cache.json': {
      etag: PLANTED[3],
      models: [
        { slug: 'gpt-6-sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'ultra' }], description: PLANTED[0] },
        { slug: 'gpt-6-astra', supported_reasoning_levels: [] },
        { slug: 42 },
      ],
    },
    '.codex/auth.json': { tokens: { access_token: PLANTED[1] } },
  }, async (home) => {
    const inventory = assertConfigured(run(['--harness', 'codex', '--config', '--home', home]), 'codex');
    assert.deepEqual(inventory.models, [
      { id: 'gpt-6-astra', provider: 'openai', efforts: [], availability: 'configured', source: '~/.codex/models_cache.json' },
      { id: 'gpt-6-luna', provider: 'openai', efforts: [], availability: 'configured', source: '~/.codex/config.toml' },
      { id: 'gpt-6-sol', provider: 'openai', efforts: ['high', 'low', 'ultra'], availability: 'configured', source: '~/.codex/models_cache.json' },
    ], 'a configured default effort is not a supported-effort list; only the cache lists efforts');
  });
});

test('config discovery reads OpenCode and Kilo provider/model lists and agent pins from JSONC', async () => {
  const config = `{
    // a comment with "quotes" and a trailing comma below
    "model": "anthropic/claude-sonnet-5", /* block */
    "small_model": "opencode/glm-5.3-flash-free",
    "agent": { "plan": { "model": "opencode/muse-spark-1.3-contributor-free", "prompt": "${PLANTED[4]}" }, "build": { "description": "no model" } },
    "provider": {
      "openrouter": { "options": { "apiKey": "${PLANTED[2]}", "headers": { "Authorization": "Bearer ${PLANTED[1]}" } }, "models": { "openai/gpt-6-sol": { "name": "x" }, "anthropic/claude-opus-5-5": {} } },
      "local": { "models": { "url-with-//-slashes": {} } },
    },
    "mcp": { "x": { "environment": { "API_KEY": "${PLANTED[0]}" } } },
  }`;
  await withHome({ '.config/opencode/opencode.jsonc': config, '.config/kilo/kilo.json': JSON.parse(config.replace(/\/\/ a comment.*\n/, '').replace('/* block */', '').replace(/,(\s*[}\]])/g, '$1')), '.kilo/kilo.jsonc': '{ "model": "kilo/kilo-auto/free" }' }, async (home) => {
    const ids = ['anthropic/claude-sonnet-5', 'local/url-with-//-slashes', 'opencode/glm-5.3-flash-free', 'opencode/muse-spark-1.3-contributor-free', 'openrouter/anthropic/claude-opus-5-5', 'openrouter/openai/gpt-6-sol'];
    const opencode = assertConfigured(run(['--harness', 'opencode', '--config', '--home', home]), 'opencode');
    assert.deepEqual(opencode.models.map((model) => model.id), ids);
    assert.equal(opencode.models.find((model) => model.id === 'openrouter/openai/gpt-6-sol').provider, 'openrouter');
    assert.ok(opencode.models.every((model) => model.source === '~/.config/opencode/opencode.jsonc'));

    const kilo = assertConfigured(run(['--harness', 'kilo', '--config', '--home', home]), 'kilo');
    assert.deepEqual(kilo.models.map((model) => model.id), [...ids, 'kilo/kilo-auto/free'].sort());
    assert.equal(kilo.models.find((model) => model.id === 'kilo/kilo-auto/free').source, '~/.kilo/kilo.jsonc');
  });
});

test('config discovery fails closed: missing or unreadable configuration yields an unknown, empty inventory', async () => {
  await withHome({ '.claude/settings.json': `{ "model": "${PLANTED[0]}` , '.codex/config.toml': 'model = 42' }, async (home) => {
    for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
      const result = run(['--harness', harness, '--config', '--home', home]);
      assert.equal(result.status, 0, result.stderr);
      const inventory = JSON.parse(result.stdout);
      assert.equal(inventory.status, 'unknown');
      assert.deepEqual(inventory.models, []);
      assert.ok(inventory.limitations.length > 0);
      for (const secret of PLANTED) assert.ok(!(result.stdout + result.stderr).includes(secret));
    }
  });
});

test('config discovery flags are exclusive with the snapshot and native modes', async () => {
  await withTempDirectory(async (home) => {
    assert.match(run(['--harness', 'codex', '--home', home]).stderr, /--home requires --config/);
    assert.match(run(['--harness', 'codex', '--config', '--native', '--home', home]).stderr, /only one of --input, --native or --config/i);
    assert.match(run(['--harness', 'codex', '--config', '--input', join(home, 'x.json'), '--home', home]).stderr, /only one of --input, --native or --config/i);
    assert.match(run(['--harness', 'codex', '--help']).stdout, /--config.*--home/s);
  });
});

// ---------------------------------------------------------------------------
// Audit fixes: id grammar, TOML shapes, symlinks, config-directory environment
// ---------------------------------------------------------------------------
const CREDENTIAL_SHAPED = [
  'https://user:hunter2pass@gateway.example/v1/model',
  'user:hunter2pass@gateway.example/v1/model',
  'xai-9fK2mQ7xLp4Zt8Rb',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl',
  'AKIAIOSFODNN7EXAMPLE',
  'ghp_16C7e42F292c6912E7710c838347Ae178B4a',
  'AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY',
  'gateway/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b',
  'sk-proj-abc123',
  `gateway/${'model-'.repeat(25)}x`,
];

test('the model-id grammar accepts every registry and fixture id and rejects credential shapes', async () => {
  const { looksLikeModelId } = await import('../../bin/discover-models.mjs');
  const top = JSON.parse(readFileSync(new URL('../../models/top-models.json', import.meta.url), 'utf8'));
  const ids = top.models.flatMap((model) => [model.key, model.canonical_api_id, ...Object.values(model.api_ids ?? {}), ...(model.aliases ?? [])]).filter(Boolean);
  ids.push('claude-opus-5-5[1m]', 'us.anthropic.claude-sonnet-5-v1:0', 'claude-sonnet-5@20260101', 'claude-haiku-4-5-20251001', 'opencode/muse-spark-1.3-contributor-free',
    'openrouter/openai/gpt-6-luna:free', 'kilo/kilo-auto/free', 'local/url-with-//-slashes', 'opus', 'accounts/fireworks/models/llama-v3p1-405b-instruct');
  for (const id of ids) assert.equal(looksLikeModelId(id), true, `${id} should be accepted`);
  for (const value of [...CREDENTIAL_SHAPED, '', ' gpt-6-sol', 'gpt 6 sol', 'gpt-6-sol\n', 42, null]) assert.equal(looksLikeModelId(value), false, `${JSON.stringify(value)} should be rejected`);
});

test('config discovery never echoes a credential-shaped value from a model field', async () => {
  await withHome({
    '.codex/config.toml': [`model = "${CREDENTIAL_SHAPED[0]}"`, '[profiles.a]', `model = "${CREDENTIAL_SHAPED[2]}"`, '[profiles.b]', `model = "${CREDENTIAL_SHAPED[1]}"`, '[profiles.ok]', 'model = "gpt-6-sol"'].join('\n'),
    '.codex/models_cache.json': { models: CREDENTIAL_SHAPED.slice(3).map((slug) => ({ slug })) },
    '.claude/settings.json': { model: CREDENTIAL_SHAPED[3], availableModels: [CREDENTIAL_SHAPED[0], 'claude-opus-5-5'] },
    '.config/opencode/opencode.json': { model: CREDENTIAL_SHAPED[5], provider: { gw: { models: { [CREDENTIAL_SHAPED[4]]: {}, 'gpt-6-luna': {} } } } },
  }, async (home) => {
    const expected = { codex: [['gpt-6-sol'], 10], claude: [['claude-opus-5-5'], 2], opencode: [['gw/gpt-6-luna'], 2] };
    for (const [harness, [ids, rejected]] of Object.entries(expected)) {
      const result = run(['--harness', harness, '--config', '--home', home]);
      assert.equal(result.status, 0, result.stderr);
      const output = result.stdout + result.stderr;
      for (const value of CREDENTIAL_SHAPED) {
        assert.ok(!output.includes(value), `${harness}: leaked ${value}`);
        for (const part of value.split(/[/@:]/).filter((piece) => piece.length >= 8)) assert.ok(!output.includes(part), `${harness}: leaked a fragment of ${value}`);
      }
      const inventory = JSON.parse(result.stdout);
      assert.deepEqual(inventory.models.map((model) => model.id), ids, harness);
      assert.ok(inventory.limitations.includes(`rejected: ${rejected} ${rejected === 1 ? 'value' : 'values'} that did not look like a model id`), `${harness}: ${JSON.stringify(inventory.limitations)}`);
    }
  });
  // The snapshot path applies the same grammar and fails closed without echoing the value.
  await withTempDirectory(async (directory) => {
    const input = join(directory, 'snapshot.json');
    await writeFile(input, JSON.stringify(snapshot({ models: [{ ...snapshot().models[0], id: CREDENTIAL_SHAPED[3] }] })));
    const result = run(['--harness', 'codex', '--input', input]);
    assert.equal(result.status, 1);
    assert.ok(!(result.stdout + result.stderr).includes('eyJ'));
  });
});

test('the Codex config reader skips multiline strings and reads dotted keys, inline tables and quoted profile names', async () => {
  const toml = [
    'model = "gpt-6-sol"',
    'notes = """',
    'model = "not-the-model"',
    'model_provider = "not-the-provider"',
    '"""',
    "banner = '''",
    "model = 'still-not-the-model'",
    "'''",
    'one_line = """model = "inline-multiline" """',
    'profiles.fast.model = "gpt-6-luna"',
    'profiles.fast.model_provider = "openai"',
    'profiles . spaced . model = "gpt-6.1-terra"',
    '[profiles."deep work"]',
    'model = "gpt-6-astra" # trailing',
    "[profiles.'lit.eral']",
    'model = "gpt-5.6-sol"',
    '[profiles.nested]',
    'settings = { model = "ignored-nested-key" }',
    '[other]',
    'profiles = { x = { model = "ignored-wrong-scope" } }',
    'model = "ignored-other-table"',
  ].join('\n');
  await withHome({ '.codex/config.toml': toml }, async (home) => {
    const inventory = assertConfigured(run(['--harness', 'codex', '--config', '--home', home]), 'codex');
    assert.deepEqual(inventory.models.map((model) => model.id), ['gpt-5.6-sol', 'gpt-6-astra', 'gpt-6-luna', 'gpt-6-sol', 'gpt-6.1-terra']);
  });
  const inline = ['model_provider = "azure"', 'profiles = { quick = { model = "gpt-6.2-sol", model_provider = "openai" }, "slow one" = { model = \'gpt-6.2-astra\', note = "a } brace, model = \\"x\\"" } }', 'model = "gpt-6-sol"'].join('\n');
  await withHome({ '.codex/config.toml': inline }, async (home) => {
    const inventory = assertConfigured(run(['--harness', 'codex', '--config', '--home', home]), 'codex');
    assert.deepEqual(inventory.models.map((model) => [model.id, model.provider]), [['gpt-6-sol', 'azure'], ['gpt-6.2-astra', 'azure'], ['gpt-6.2-sol', 'openai']]);
  });
});

test('config discovery refuses a settings file or config directory whose real path leaves the home root', { skip: process.platform === 'win32' }, async () => {
  await withTempDirectory(async (outside) => {
    await writeFile(join(outside, 'settings.json'), JSON.stringify({ model: 'claude-opus-5' }));
    await writeFile(join(outside, 'config.toml'), 'model = "gpt-6-astra"');
    await withHome({ 'real/settings.json': { model: 'claude-sonnet-5' } }, async (home) => {
      await mkdir(join(home, '.claude'));
      await symlink(join(outside, 'settings.json'), join(home, '.claude', 'settings.json'));
      await symlink(outside, join(home, '.codex'));
      const claude = JSON.parse(run(['--harness', 'claude', '--config', '--home', home]).stdout);
      assert.deepEqual(claude.models, []);
      assert.ok(claude.limitations.includes('~/.claude/settings.json resolves outside the home root; it was not read.'), JSON.stringify(claude.limitations));
      const codex = JSON.parse(run(['--harness', 'codex', '--config', '--home', home]).stdout);
      assert.deepEqual(codex.models, []);
      assert.ok(codex.limitations.includes('~/.codex/config.toml resolves outside the home root; it was not read.'));
      assert.ok(!JSON.stringify([claude, codex]).includes(outside), 'the outside path is not echoed');

      // A link that stays inside the home root is an ordinary file.
      await rm(join(home, '.claude', 'settings.json'));
      await symlink(join(home, 'real', 'settings.json'), join(home, '.claude', 'settings.json'));
      assert.deepEqual(JSON.parse(run(['--harness', 'claude', '--config', '--home', home]).stdout).models.map((model) => model.id), ['claude-sonnet-5']);
    });
  });
});

test('config discovery honours CLAUDE_CONFIG_DIR, CODEX_HOME and XDG_CONFIG_HOME, and --home overrides them', async () => {
  const { discoverConfig } = await import('../../bin/discover-models.mjs');
  await withHome({
    '.claude/settings.json': { model: 'claude-sonnet-5' },
    '.codex/config.toml': 'model = "gpt-6-sol"',
    '.config/opencode/opencode.json': { model: 'openai/gpt-6-sol' },
    '.kilo/kilo.json': { model: 'kilo/kilo-auto/free' },
    'alt/claude/settings.json': { model: 'claude-opus-5-5' },
    'alt/codex/config.toml': 'model = "gpt-6-astra"',
    'alt/xdg/opencode/opencode.json': { model: 'openai/gpt-6-luna' },
    'alt/xdg/kilo/kilo.json': { model: 'anthropic/claude-opus-5-5' },
  }, async (home) => {
    const env = { CLAUDE_CONFIG_DIR: join(home, 'alt/claude'), CODEX_HOME: join(home, 'alt/codex'), XDG_CONFIG_HOME: join(home, 'alt/xdg') };
    const seen = async (harness, options) => (await discoverConfig(harness, options)).models.map((model) => [model.id, model.source]);
    assert.deepEqual(await seen('claude', { home, env }), [['claude-opus-5-5', '$CLAUDE_CONFIG_DIR/settings.json']]);
    assert.deepEqual(await seen('codex', { home, env }), [['gpt-6-astra', '$CODEX_HOME/config.toml']]);
    assert.deepEqual(await seen('opencode', { home, env }), [['openai/gpt-6-luna', '$XDG_CONFIG_HOME/opencode/opencode.json']]);
    assert.deepEqual(await seen('kilo', { home, env }), [['anthropic/claude-opus-5-5', '$XDG_CONFIG_HOME/kilo/kilo.json'], ['kilo/kilo-auto/free', '~/.kilo/kilo.json']]);
    // An empty or relative override is not a directory to trust.
    assert.deepEqual(await seen('claude', { home, env: { CLAUDE_CONFIG_DIR: '' } }), [['claude-sonnet-5', '~/.claude/settings.json']]);
    assert.deepEqual(await seen('codex', { home, env: { CODEX_HOME: 'alt/codex' } }), [['gpt-6-sol', '~/.codex/config.toml']]);
    // --home overrides the environment.
    assert.deepEqual(await seen('claude', { home, env, homeExplicit: true }), [['claude-sonnet-5', '~/.claude/settings.json']]);

    // Through the CLI: the environment is read when --home is absent, ignored when it is given.
    const fromEnv = JSON.parse(run(['--harness', 'codex', '--config'], { HOME: home, ...env }).stdout);
    assert.deepEqual(fromEnv.models.map((model) => model.id), ['gpt-6-astra']);
    const overridden = JSON.parse(run(['--harness', 'codex', '--config', '--home', home], env).stdout);
    assert.deepEqual(overridden.models.map((model) => model.id), ['gpt-6-sol']);
  });
});

test('config discovery never echoes a credential-shaped value from a provider field', async () => {
  const shaped = ['xai-9fK2mQ7xLp4Zt8Rb', 'AKIAIOSFODNN7EXAMPLE', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl', 'ghp_16C7e42F292c6912E7710c838347Ae178B4a', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b'];
  for (const value of shaped) {
    await withHome({
      '.codex/config.toml': [`model_provider = "${value}"`, 'model = "gpt-6-sol"', '[profiles.p]', 'model = "gpt-6-luna"', `model_provider = "${value}"`].join('\n'),
      '.config/opencode/opencode.json': { provider: { [value]: { models: { 'gpt-6-luna': {} } } } },
    }, async (home) => {
      const codex = run(['--harness', 'codex', '--config', '--home', home]);
      assert.equal(codex.status, 0, codex.stderr);
      assert.ok(!(codex.stdout + codex.stderr).includes(value), `codex leaked ${value}`);
      assert.deepEqual(JSON.parse(codex.stdout).models.map((model) => [model.id, model.provider]), [['gpt-6-luna', 'openai'], ['gpt-6-sol', 'openai']]);
      const opencode = run(['--harness', 'opencode', '--config', '--home', home]);
      assert.equal(opencode.status, 0, opencode.stderr);
      assert.ok(!(opencode.stdout + opencode.stderr).includes(value), `opencode leaked ${value}`);
      assert.deepEqual(JSON.parse(opencode.stdout).models, []);
    });
  }
});
