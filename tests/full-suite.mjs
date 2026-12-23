// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The two suites: `npm test` runs a reduced part of the slow files, `npm run test:full` every case (tests/full-preload.mjs).
import test from 'node:test';

export const FULL = Boolean(process.env.SUITE_FULL);
/** A test of `npm run test:full` only; `npm test` lists it as skipped, with this reason. */
export const fullTest = (name, fn) => test(name, { skip: FULL ? false : 'slow variant: npm run test:full runs it' }, fn);
