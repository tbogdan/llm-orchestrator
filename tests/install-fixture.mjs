// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Shared by the install and uninstall tests: a tiny package source and a throwaway home, state root and project.
import {mkdir, mkdtemp, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, relative} from 'node:path';

export async function write(root, path, content) {
  await mkdir(dirname(join(root, path)), {recursive: true});
  await writeFile(join(root, path), content);
}

export const packageFiles = (version) => ({
  'SKILL.md': `# skill ${version}\n`,
  'protocol.md': `protocol ${version}\n`,
  'package.json': `${JSON.stringify({name: 'llm-orchestrator', version})}\n`,
  'lib/a.mjs': `export const a = '${version}';\n`,
  'bin/gate.mjs': `// gate ${version}\n`,
});

export async function makePackage(root, files) {
  for (const [path, content] of Object.entries(files)) await write(root, path, content);
  return root;
}

export async function sandbox(t, prefix = 'install-') {
  const base = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(base, {recursive: true, force: true}));
  const home = join(base, 'home');
  const project = join(base, 'project');
  const state = join(base, 'state');
  const skills = join(home, '.agents', 'skills');
  for (const directory of [home, project, state]) await mkdir(directory, {recursive: true});
  const source = await makePackage(join(base, 'v1'), packageFiles('1.0.0'));
  const options = (extra = {}) => ({project, home, env: {}, stateRoot: state, skillsRoot: skills, packageRoot: source, harnesses: ['claude'], ...extra});
  return {base, home, project, state, skills, runtime: join(skills, 'orchestrate-core'), source, options};
}

/** Every file below `root`, relative, sorted. */
export async function filesUnder(root) {
  const found = [];
  const walk = async (current) => {
    let entries;
    try {
      entries = await readdir(current, {withFileTypes: true});
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else found.push(relative(root, path));
    }
  };
  await walk(root);
  return found.sort();
}
