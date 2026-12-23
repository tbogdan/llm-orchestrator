// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The turn-end marker is taught as a plain last line; it is read inside a link definition or an HTML comment too.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { continueNudgeFor, deferNudgeFor, turnEndMarker, turnEndSignal } from '../lib/flow-gate.mjs';

const plain = (kind) => `[[llm-orchestrator:turn-end ${kind}]]`;
const FORMS = [plain, (kind) => `[//]: # (${plain(kind)})`, (kind) => `<!-- ${plain(kind)} -->`];

test('every form is read as the last line, and none inside code or a quote', () => {
  for (const form of FORMS) {
    for (const kind of ['defers', 'continues', 'waits']) {
      const text = `The parser is done.\n\n${form(kind)}\n`;
      assert.equal(turnEndMarker(text), kind, text);
      assert.equal(turnEndSignal(text), kind, text);
    }
    const mark = form('waits');
    for (const text of [`\`${mark}\``, `\`\`\`\n${mark}\n\`\`\``, `> ${mark}`, `"${mark}"`]) assert.equal(turnEndMarker(`Done.\n\n${text}`), null, text);
  }
});

test('the reminders teach the plain line and say what it is for', () => {
  for (const text of [continueNudgeFor(), deferNudgeFor()]) {
    for (const kind of ['defers', 'continues', 'waits']) assert.ok(text.includes(plain(kind)), text);
    assert.match(text, /it tells the flow gate how the turn ends/);
    assert.doesNotMatch(text, /<!--|\[\/\/\]: #/);
  }
});
