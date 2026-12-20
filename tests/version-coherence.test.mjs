// Version coherence of the repo's own manifests (todo t554, t555). Every versioned manifest of this repo carries the same
// version: package.json and .claude-plugin/plugin.json (the only two that hold a `version` key today; the marketplace
// manifest has none). A CHANGELOG-like file, if the repo ever has one, must mention that version.
//
// Out of scope here: the site (a separate deployment outside this repo). Nothing in this file reads a site path; the
// manifest list below is repo-local by construction and asserted so.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));

/** The repo's JSON manifests that carry a top-level `version`: the root package.json and the .claude-plugin/ files. */
const MANIFESTS = ['package.json', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json'];

test('the repo manifests carry one version: package.json and plugin.json agree, and every manifest that names a version names the same one', () => {
  const pkg = readJson('package.json').version;
  assert.match(pkg, /^\d+\.\d+\.\d+$/, `package.json version is not semver: ${pkg}`);
  const versioned = MANIFESTS.map((path) => [path, readJson(path).version]).filter(([, version]) => version !== undefined);
  assert.ok(versioned.some(([path]) => path === 'package.json'), 'package.json has no version');
  assert.ok(versioned.some(([path]) => path === '.claude-plugin/plugin.json'), '.claude-plugin/plugin.json has no version');
  for (const [path, version] of versioned) assert.equal(version, pkg, `${path} carries ${version}, package.json carries ${pkg}`);
});

test('the manifest list is repo-local: every manifest the version check reads lies inside the repo, none outside it', () => {
  for (const path of MANIFESTS) {
    const absolute = resolve(root, path);
    assert.ok(absolute.startsWith(root + sep), `${path} resolves outside the repo: ${absolute}`);
    assert.ok(existsSync(absolute), `${relative(root, absolute)} is missing`);
    assert.ok(statSync(absolute).isFile(), `${path} is not a file`);
  }
});

test('a CHANGELOG-like file at the repo root, if one exists, mentions the manifest version', () => {
  const version = readJson('package.json').version;
  const changelogs = readdirSync(root).filter((name) => /^(CHANGELOG|RELEASES|HISTORY)(\.|$)/i.test(name));
  for (const name of changelogs) {
    assert.ok(readFileSync(join(root, name), 'utf8').includes(version), `${name} does not mention version ${version}`);
  }
});

// The site (a separate deployment, ../site-llm or LLM_ORCHESTRATOR_SITE_DIR) names the release it documents. Every "release X"
// and "vX" it prints, and every 1.<minor>.<patch> of the same minor series, must be the package version (t561). Skipped with
// a message when the directory is absent, the convention of tests/cost-docs-guard.test.mjs.
const SITE_DIR = process.env.LLM_ORCHESTRATOR_SITE_DIR || join(root, '..', 'site-llm');
const SITE_VERSION_FILES = ['index.html', 'llms.txt', 'llms-full.txt'];
const siteAbsent = !existsSync(SITE_DIR) && `the site directory ${SITE_DIR} is absent (set LLM_ORCHESTRATOR_SITE_DIR to check it)`;

test('the site names the package version wherever it names a release (release X, vX, or the same 1.<minor> series)', { skip: siteAbsent }, () => {
  const version = readJson('package.json').version;
  const [, major, minor] = /^(\d+)\.(\d+)\.\d+$/.exec(version);
  const named = [];
  for (const file of SITE_VERSION_FILES.filter((name) => existsSync(join(SITE_DIR, name)))) {
    readFileSync(join(SITE_DIR, file), 'utf8').split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/(?:\brelease\s|\bv)(\d+\.\d+\.\d+)\b|\b(\d+\.\d+\.\d+)\b/gi)) {
        const found = match[1] ?? match[2];
        const sameSeries = found.startsWith(`${major}.${minor}.`);
        if (match[1] !== undefined || sameSeries) named.push({ where: `${file}:${index + 1}`, found });
      }
    });
  }
  assert.ok(named.some(({ found }) => found === version), `GUARD: the site names no release ${version}; the regex found ${JSON.stringify(named.slice(0, 5))}`);
  const stale = named.filter(({ found }) => found !== version);
  assert.deepEqual(stale, [], `the site names ${stale.map(({ where, found }) => `${found} (${where})`).join(', ')}, but package.json is ${version}`);
});
