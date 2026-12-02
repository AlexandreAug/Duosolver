const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
module.exports = (async () => {
  let saved = { duolingoCorrections: { legacy: { schemaVersion: 3, answer: 'unverified' } } };
  const context = vm.createContext({ chrome: { storage: { local: {
    get: async defaults => structuredClone({ ...defaults, ...saved }),
    set: async values => { await new Promise(r => setTimeout(r, 2)); saved = structuredClone({ ...saved, ...values }); }
  } } } });
  for (const file of ['shared.js', 'background-learning.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
  const memory = context.DuoSolverLearning;
  const descriptor = { exerciseType: 'text_input', sourceSignature: 'O cachorro é pequeno', contextSignature: '', direction: 'to-en' };
  assert.equal((await memory.lookup('legacy', descriptor)).answer, '');
  const base = { descriptor, challenge: 'Translate', outcome: 'correct', attempted: 'The dog is small.' };
  await Promise.all([memory.learn({ ...base, key: 'a', eventId: 'tab1:1' }), memory.learn({ ...base, key: 'b', eventId: 'tab2:1' })]);
  assert.ok(saved.duolingoCorrections.a && saved.duolingoCorrections.b, 'concurrent tabs must not lose writes');
  await memory.learn({ ...base, key: 'a', eventId: 'tab1:1' });
  assert.equal(saved.duolingoCorrections.a.acceptedCount, 1, 'duplicate feedback must be idempotent');
  await memory.learn({ ...base, key: 'a', eventId: 'tab1:2', outcome: 'incorrect' });
  assert.equal((await memory.lookup('a', descriptor)).answer, '');
  assert.deepEqual(Array.from((await memory.lookup('a', descriptor)).rejectedAnswers), ['The dog is small.']);
  await memory.learn({ ...base, key: 'a', eventId: 'tab1:3', outcome: 'incorrect', correction: 'The dog is little.' });
  assert.equal((await memory.lookup('a', descriptor)).answer, 'The dog is little.');
  await memory.learn({ ...base, key: 'a', eventId: 'tab1:4' });
  assert.equal((await memory.lookup('a', descriptor)).rejectedAnswers.length, 0);
  assert.equal((await memory.lookup('a', descriptor)).answer, 'The dog is little.', 'captura posterior não substitui correção oficial');
  assert.equal((await memory.lookup('new-context', { ...descriptor, contextSignature: 'The dog | .' })).answer,
    'The dog is little.', 'correção oficial permanece disponível quando muda a lacuna');
  assert.equal((await memory.lookup('different-source', { ...descriptor, sourceSignature: 'Outra frase', contextSignature: 'The dog | .' })).answer, '');
  await memory.clear();
  assert.equal(Object.keys(saved.duolingoCorrections).length, 0);
  console.log('learning concurrency/confirmation tests: ok');
})();
