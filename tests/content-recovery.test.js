const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
const runSource = source.slice(source.indexOf('  async function run(runId)'), source.indexOf('  function recoverVisibleFeedback()'));

async function scenario({ failures = 0, stopDuringDelay = false, feedback = false, phase = 'answer', recoveryThrows = false, failureMessage = 'Resposta inválida da IA' } = {}) {
  const state = { running: true, runId: 1, phase, solveFailureCount: 0 };
  const attempts = [];
  let paused = false;
  let cancellations = 0;
  const context = vm.createContext({
    state,
    isCurrent: id => state.running && state.runId === id,
    answerCurrent: async () => {
      attempts.push(state.solveFailureCount);
      if (attempts.length <= failures) throw new Error(failureMessage);
      state.running = false;
    },
    advance: async () => { throw new Error('Botão ainda indisponível'); },
    recoverVisibleFeedback: () => {
      if (recoveryThrows) throw new Error('Falha ao reler o DOM');
      if (!feedback) return false;
      state.running = false;
      return true;
    },
    cancelActiveSolveRequest: () => { cancellations += 1; },
    publish() {},
    delay: async () => { if (stopDuringDelay) state.running = false; },
    fail: () => { paused = true; state.running = false; }
  });
  vm.runInContext(runSource, context);
  await context.run(1);
  return { state, attempts, paused, cancellations };
}

module.exports = (async () => {
  const resumeSource = source.slice(source.indexOf('  function resumeAfterIntervention()'), source.indexOf('  async function run(runId)'));
  for (const [answer, clickWorks, expected] of [['', true, 'answer'], ['My', false, 'answer'], ['My', true, 'advance']]) {
    let clicks = 0;
    const state = { runId: 1, textAttemptCounts: new Map() };
    const context = vm.createContext({ state, captureManualAnswer: () => answer,
      findProgressButton: kind => kind === 'check' ? {} : null,
      clickProgressButton: () => { clicks += 1; return clickWorks; }, publish() {}, run() {} });
    vm.runInContext(resumeSource, context);
    context.resumeAfterIntervention();
    assert.equal(state.phase, expected);
    assert.equal(clicks, answer ? 1 : 0, 'não verifica campo vazio');
  }
  const advanceSource = source.slice(source.indexOf('  async function advance(runId)'), source.indexOf('  function snapshot()'));
  for (const [key, answer] of [['new', 'My'], ['old', '']]) {
    const state = { phase: 'advance', currentChallengeKey: 'old' };
    const context = vm.createContext({ state, findProgressButton: () => null,
      snapshot: () => ({ exerciseType: 'text_input' }), makeChallengeKey: () => key,
      captureWritableAnswer: () => answer, waitFor: async test => test(),
      isCurrent: () => true, publish() {}, TIMING: { progressPoll: 40 } });
    vm.runInContext(advanceSource, context);
    await context.advance(1);
    assert.equal(state.phase, 'answer', 'retoma resolução quando a página muda ou o campo esvazia');
  }
  const captureSource = source.slice(source.indexOf('  function completeCapturedTextAnswer('), source.indexOf('  function captureWritableAnswer('));
  const captureContext = vm.createContext({
    normalize: value => String(value || '').replace(/\s+/g, ' ').trim(),
    fold: value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase()
  });
  vm.runInContext(captureSource, captureContext);
  const cloze = { textEntryMode: 'cloze', writableElement: { context: { before: 'I used to play tennis,', after: '.' } } };
  assert.equal(captureContext.completeCapturedTextAnswer(cloze, "I used to play tennis, but now I don't"), "I used to play tennis, but now I don't.");
  assert.equal(captureContext.completeCapturedTextAnswer(cloze, "but now I don't."), "I used to play tennis, but now I don't.");
  const recovered = await scenario({ failures: 2 });
  assert.deepEqual(recovered.attempts, [0, 1, 2]);
  assert.equal(recovered.paused, false);
  const exhausted = await scenario({ failures: 99 });
  assert.equal(exhausted.attempts.length, 5);
  assert.equal(exhausted.paused, true);
  const failedRecovery = await scenario({ failures: 99, recoveryThrows: true });
  assert.equal(failedRecovery.attempts.length, 5);
  assert.equal(failedRecovery.paused, true, 'falha na recuperação não deixa a execução presa em Lendo exercício');
  const uncertain = await scenario({ failures: 99, failureMessage: 'ERRO 321 - Revisão insegura.' });
  assert.equal(uncertain.attempts.length, 1);
  assert.equal(uncertain.paused, true);
  const stopped = await scenario({ failures: 99, stopDuringDelay: true });
  assert.equal(stopped.attempts.length, 1);
  assert.equal(stopped.paused, false);
  const advance = await scenario({ phase: 'advance' });
  assert.deepEqual(advance.attempts, [1], 'relê a atividade quando o avanço falha');
  const evaluated = await scenario({ failures: 1, feedback: true });
  assert.equal(evaluated.cancellations, 0, 'prioriza feedback já visível');
  console.log('content recovery tests: ok');
})();
