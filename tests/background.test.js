const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = vm.createContext({
  installWrites: [],
  chrome: {
    runtime: { onMessage: { addListener() {} }, onInstalled: { addListener(listener) { context.installListener = listener; } } },
    storage: { local: { get: async () => ({}), set: async values => context.installWrites.push(values) } }
  },
  console,
  fetch,
  structuredClone,
  AbortController,
  setTimeout,
  clearTimeout,
  importScripts() {}
});
for (const file of ["shared.js", "background-validators.js", "background-ollama.js", "background.js"]) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  vm.runInContext(source, context, { filename: file });
}

assert.equal(typeof context.installListener, "function");
assert.equal(context.humanizeError(new Error('ERRO 403 - Não encontrei uma atividade textual aberta.')), 'ERRO 403 - Não encontrei uma atividade textual aberta.');
assert.match(context.humanizeError(new Error('Failed to fetch')), /^ERRO 210 - /);
assert.match(context.humanizeError(new Error('Falha externa.')), /^ERRO 900 - /);
context.installListener({ reason: "update", previousVersion: "0.60.5" });
assert.deepEqual(context.installWrites, [], "atualização não deve reativar preferência de monitoramento");
context.installListener({ reason: "install" });
assert.equal(context.installWrites.length, 1, "instalação nova deve gravar a preferência padrão");
assert.equal(context.installWrites[0].monitoringEnabled, true, "instalação nova deve ativar monitoramento por padrão");

assert.equal(
  vm.runInContext("MULTIPLE_CHOICE_SCHEMA.properties.selectedText.enum", context),
  undefined
);

context.directVocabularySnapshot = {
  challengePromptLines: ["Selecione o significado correto:", "continuação"],
  multipleChoiceOptions: [
    { id: "one", text: "the way I see it" },
    { id: "two", text: "expectation" },
    { id: "three", text: "sequel" }
  ]
};
assert.equal(
  vm.runInContext("extractDirectVocabularyTerm(directVocabularySnapshot)", context),
  "continuação"
);
context.contextualChoiceSnapshot = {
  challengePromptLines: ["Complete o espaço vazio:", "This is an entire sentence with a blank."],
  multipleChoiceOptions: [{ id: "one", text: "first" }, { id: "two", text: "second" }]
};
assert.equal(vm.runInContext("extractDirectVocabularyTerm(contextualChoiceSnapshot)", context), "");

context.fastWordBankLines = ["Escreva em português:", "This test is too hard!"];
context.fastWordBankTokens = ["demais", "prova", "teste", "Essa", "difícil", "está", "esta", "aqui", "Com"]
  .map((text, index) => ({ id: `word-${index}`, text }));
assert.equal(vm.runInContext(
  "extractWordBankSourceText(fastWordBankLines)", context
), "This test is too hard!");
context.englishAnswerSnapshot = { targetLanguage: "English" };
assert.equal(vm.runInContext(
  "DuoSolverValidators.answerLikelyWrongLanguage(englishAnswerSnapshot, 'O cachorro é pequeno')", context
), true);
assert.equal(vm.runInContext(
  "DuoSolverValidators.answerLikelyWrongLanguage(englishAnswerSnapshot, 'The dog is small')", context
), false);
context.performanceEvents = [
  { type: 'solve', outcome: 'solved', calls: 2, thinkingCalls: 1, durationMs: 1800, models: ['qwen3:14b'] },
  { type: 'feedback', outcome: 'correct', corrected: false }
];
context.performanceSummary = vm.runInContext("summarizePerformance(performanceEvents, 1000, 61000)", context);
assert.deepEqual(JSON.parse(JSON.stringify(context.performanceSummary)), {
  from: 1000, to: 61000, intervalMs: 60000, solves: 1, solved: 1, failed: 0, cancelled: 0,
  feedback: 1, correct: 1, incorrect: 0, corrections: 0, calls: 2, thinkingCalls: 1,
  durationMs: 1800, models: ['qwen3:14b']
});

context.capitalizedTokens = [
  { id: "one", text: "família" },
  { id: "two", text: "Nossa" },
  { id: "three", text: "reunião" }
];
assert.equal(vm.runInContext("findUniqueCapitalizedToken(capitalizedTokens).text", context), "Nossa");
context.testChoiceSnapshot = { mistakeCount: 0, retryLevel: 0, storyMode: false };
context.testChoiceResult = { confidence: 0.95, completedSentence: "The answer is sequel." };
assert.equal(vm.runInContext(
  "DuoSolverValidators.choiceNeedsReview(testChoiceSnapshot, testChoiceResult, 'sequel')",
  context
), false);
context.testChoiceResult.completedSentence = "The answer is expectation.";
assert.equal(vm.runInContext(
  "DuoSolverValidators.choiceNeedsReview(testChoiceSnapshot, testChoiceResult, 'sequel')",
  context
), true);

context.testBankAnalysis = vm.runInContext(
  "DuoSolverValidators.analyzeWordBank(['Essa','prova','está','difícil','demais'], 'This test is too hard', fastWordBankTokens)",
  context
);
assert.equal(context.testBankAnalysis.suspiciouslyShort, false);
assert.equal(context.testBankAnalysis.suspiciouslyLong, false);
context.testWordBankSnapshot = { mistakeCount: 0, retryLevel: 0, storyMode: false, targetLanguage: "English" };
context.testWordBankResult = { answerTokens: ["car", "red"], completedSentence: "red car", confidence: 0.99 };
assert.equal(vm.runInContext(
  "DuoSolverValidators.wordBankNeedsReview(testWordBankSnapshot, testWordBankResult, 'carro vermelho', [{text:'red'}, {text:'car'}])",
  context
), true, "a ordem literal deve exigir revisão da composição da frase");

function learnedActions(answer, texts) {
  context.testAnswer = answer;
  context.testTokens = texts.map((text, index) => ({ id: `token-${index}`, text }));
  const result = vm.runInContext("mapLearnedAnswer(testAnswer, testTokens)", context);
  return result === null ? null : JSON.parse(JSON.stringify(result));
}

assert.deepEqual(
  learnedActions(
    "Nossa reunião de família anual é no mês que vem.",
    ["Ninguém", "Nossa", "família", "reunião", "anual", "é", "que", "vem", "no", "mês", "de"]
  ).map((action) => action.id),
  ["token-1", "token-3", "token-10", "token-2", "token-4", "token-5", "token-8", "token-9", "token-6", "token-7"]
);

assert.deepEqual(
  learnedActions(
    "Eu não vou lá a menos que eles tenham pratos vegetarianos.",
    ["vida", "Eu", "pratos", "não", "eles", "vou", "menos", "lá", "a", "tenham", "vegetarianos", "que"]
  ).map((action) => action.id),
  ["token-1", "token-3", "token-5", "token-7", "token-8", "token-6", "token-11", "token-4", "token-9", "token-2", "token-10"]
);

assert.equal(learnedActions("Uma palavra ausente.", ["Uma", "palavra"]), null);
assert.deepEqual(
  learnedActions(
    "Antes Antes de de nós nós irmos irmos nós nós deveríamos deveríamos comprar comprar presentes presentes para para todas todas",
    ["sangue", "comprar", "de", "todas", "nós", "embora", "Antes", "catorze", "nós", "talvez", "irmos", "para", "deveríamos", "presentes", "pior"]
  ).map((action) => action.id),
  ["token-6", "token-2", "token-4", "token-10", "token-8", "token-12", "token-1", "token-13", "token-11", "token-3"],
  "memória antiga com duplicações consecutivas deve ser reparada sem Ollama"
);

context.testAnswer = "Can you type this document for me, please?";
context.testOptions = [
  { id: "one", text: "door" },
  { id: "two", text: "document" },
  { id: "three", text: "drink" }
];
assert.equal(vm.runInContext("findLearnedOption(testAnswer, testOptions).id", context), "two");

context.testCompletedAnswer = "There was a lot of traffic downtown.";
context.testFieldContext = { before: "There was", after: "." };
assert.equal(
  vm.runInContext("extractMissingText(testCompletedAnswer, testFieldContext)", context),
  "a lot of traffic downtown"
);
context.testCompletedAnswer = "Maybe there was a lot of traffic.";
context.testFieldContext = { before: "Maybe there was", after: "." };
assert.equal(
  vm.runInContext("extractMissingText(testCompletedAnswer, testFieldContext)", context),
  "a lot of traffic"
);
context.testCompletedAnswer = "The bridge is icy.";
context.testFieldContext = { before: "The bridge", after: "icy." };
assert.equal(
  vm.runInContext("extractMissingText(testCompletedAnswer, testFieldContext)", context),
  "is"
);
context.testCompletedAnswer = "I tell people with high blood pressure not to drink alcohol.";
context.testFieldContext = { before: "", after: "not to drink alcohol." };
assert.equal(
  vm.runInContext("extractMissingText(testCompletedAnswer, testFieldContext)", context),
  "I tell people with high blood pressure"
);
context.testClozeContext = { before: "", after: "was a hundred dollars!" };
assert.equal(
  vm.runInContext(
    "normalizeClozeAnswer('The total for the shoes was a hundred dollars! was a hundred dollars!', testClozeContext)",
    context
  ),
  "The total for the shoes",
  "trechos fixos repetidos devem ser removidos da lacuna"
);
context.testClozeContext = { before: "", after: "my favorite old shirt!" };
assert.equal(
  vm.runInContext(
    "normalizeClozeAnswer(\"Please don't throw away my favorite old shirt! my favorite old shirt!\", testClozeContext)",
    context
  ),
  "Please don't throw away",
  "o sufixo repetido não deve ser enviado ao campo"
);

context.testRejectedSnapshot = {
  rejectedAnswers: ["It is an interesting neighborhood, popular with students."]
};
assert.throws(
  () => vm.runInContext(
    "assertNotRejected('It is an interesting neighborhood, popular with students!', testRejectedSnapshot)",
    context
  ),
  /resposta rejeitada/
);
assert.doesNotThrow(() => vm.runInContext(
  "assertNotRejected(`It's a cool neighborhood, popular with students.`, testRejectedSnapshot)",
  context
));

context.testRejectedSnapshot = {
  textEntryMode: "cloze",
  writableElement: { context: { before: "The bridge", after: "icy." } },
  rejectedAnswers: ["The bridge was icy."]
};
assert.throws(
  () => vm.runInContext("assertTextNotRejected('was', testRejectedSnapshot)", context),
  /resposta rejeitada/
);
assert.doesNotThrow(() => vm.runInContext(
  "assertTextNotRejected('is', testRejectedSnapshot)",
  context
));

context.testRejectedTokens = [
  { id: "one", text: "Nossa" },
  { id: "two", text: "família" },
  { id: "three", text: "reunião" }
];
context.testRejectedActions = [
  { type: "click", id: "one", value: "" },
  { type: "click", id: "three", value: "" },
  { type: "click", id: "two", value: "" }
];
context.testRejectedSnapshot = { rejectedAnswers: ["Nossa reunião família"] };
assert.throws(
  () => vm.runInContext(
    "assertActionsNotRejected(testRejectedActions, testRejectedTokens, testRejectedSnapshot)",
    context
  ),
  /resposta rejeitada/
);

console.log("background tests: ok");

module.exports = (async () => {
  const snapshot = {
    textEntryMode: 'cloze', targetLanguage: 'English',
    challengePromptLines: ['Escreva a palavra que falta:', 'Minha carteira de motorista foi roubada!'],
    writableElement: { id: 'blank', context: { before: '', after: "driver's license was stolen!" } },
    preferredAnswer: "My driver's license was stolen!", rejectedAnswers: []
  };
  const learned = await context.solveTextInput(snapshot, 'test', async () => { throw new Error('Não deveria consultar a IA'); });
  assert.equal(learned.actions[0].value, 'My');
  let calls = 0;
  const fallback = await context.solveTextInput({ ...snapshot, preferredAnswer: 'driver' }, 'test', async () => {
    calls += 1;
    return { fullTranslation: "My driver's license was stolen!", confidence: 1 };
  });
  assert.equal(fallback.actions[0].value, 'My');
  assert.equal(calls, 1, 'memória incompatível deve provocar uma nova análise');
  const fernanda = { ...snapshot, preferredAnswer: '',
    challengePromptLines: ['Complete a frase:', 'Fernanda se preocupa com a família dela às vezes.'],
    writableElement: { id: 'blank', context: { before: '', after: 'about her family sometimes.' } } };
  const solution = await context.solveTextInput(fernanda, 'test', async () => ({
    fullTranslation: 'Fernanda worries about her family sometimes.', confidence: 1
  }));
  assert.equal(solution.actions[0].value, 'Fernanda worries');
  const windows = { ...fernanda,
    challengePromptLines: ['Complete a frase:', 'Eu fechei as janelas antes de eu sair.'],
    writableElement: { id: 'blank', context: { before: '', after: 'I left.' } } };
  for (const proposal of ['I closed the windows before leaving.', 'I closed the windows before']) {
    let repairs = 0;
    const repaired = await context.solveTextInput(windows, 'test', async (prompt) => {
      repairs += 1;
      if (repairs === 2) {
        assert.match(prompt, /STRUCTURAL_REPAIR/);
        assert.ok(prompt.includes(proposal));
      }
      return repairs === 1 ? { fullTranslation: proposal, confidence: 1 }
        : { answerText: 'I closed the windows before', completedSentence: 'I closed the windows before I left.', confidence: 1 };
    });
    assert.equal(repaired.actions[0].value, 'I closed the windows before');
    assert.equal(repairs, 2, 'repara uma proposta incompatível em vez de repetir a mesma solicitação');
  }
  let invalidCalls = 0;
  await assert.rejects(() => context.solveTextInput(windows, 'test', async () => {
    invalidCalls += 1;
    return { fullTranslation: 'I closed the windows before leaving.', confidence: 1 };
  }), /ERRO 308/);
  assert.equal(invalidCalls, 2, 'reparo limitado a uma consulta extra, sem preencher proposta incompatível');
  const apples = { ...fernanda, targetLanguage: '',
    challengePromptLines: ['Complete a frase:', 'Nós precisamos de seis maçãs.'],
    writableElement: { id: 'blank', context: { before: 'We need', after: '.' } } };
  assert.equal(context.requestedTargetLanguage(apples), 'English');
  for (const proposal of ['six apples', 'Nós precisamos de seis maçãs.', 'We require six apples.']) {
    let appleCalls = 0;
    const answer = await context.solveTextInput(apples, 'test', async (prompt, _model, schema) => {
      appleCalls += 1;
      assert.match(prompt, /TARGET_LANGUAGE: English/);
      if (appleCalls === 1) return { fullTranslation: proposal, confidence: 1 };
      assert.ok(schema.properties.answerText && schema.properties.completedSentence);
      return { answerText: 'six apples', completedSentence: 'We need six apples.', confidence: 1 };
    });
    assert.equal(answer.actions[0].value, 'six apples');
    assert.equal(appleCalls, 2);
  }
  const directApples = await context.solveTextInput(apples, 'test', async () => ({ fullTranslation: 'We need six apples.', confidence: 1 }));
  assert.equal(directApples.actions[0].value, 'six apples');
  await assert.rejects(() => context.solveTextInput(apples, 'test', async (_prompt, _model, schema) =>
    schema.properties.fullTranslation ? { fullTranslation: 'six apples', confidence: 1 }
      : { answerText: 'six apples', completedSentence: 'We need seven apples.', confidence: 1 }), /ERRO 308/);
  assert.equal(context.installWrites.at(-1).lastClozeDiagnostic.initialProposal, 'six apples');
  assert.equal(context.installWrites.at(-1).lastClozeDiagnostic.repairedSentence, 'We need seven apples.');
  await assert.rejects(() => context.solveTextInput({ ...apples, rejectedAnswers: ['We need six apples.'] }, 'test', async (_prompt, _model, schema) =>
    schema.properties.fullTranslation ? { fullTranslation: 'six apples', confidence: 1 }
      : { answerText: 'six apples', completedSentence: 'We need six apples.', confidence: 1 }), /ERRO 317/);
  await assert.rejects(() => context.solveTextInput(fernanda, 'test', async () => ({
    fullTranslation: 'Fernanda worries', confidence: 1
  })), /trecho válido/);
  await assert.rejects(() => context.solveTextInput({ ...snapshot, rejectedAnswers: [snapshot.preferredAnswer] }, 'test'), /resposta rejeitada/);
  console.log('learned cloze regression tests: ok');
  let assemblyCalls = 0;
  const assembly = await context.solveWordBank({
    audioWordBankPrompt: true,
    exercisePromptLines: ['Forme a frase que você ouvir:', 'Oscar walks confidently'],
    wordBankTokens: ['the', 'door', 'to'].map(text => ({ id: text, text }))
  }, 'test', async (prompt) => {
    assemblyCalls += 1;
    assert.match(prompt, /SENTENCE_ASSEMBLY_MODE/);
    assert.match(prompt, /Oscar walks confidently/);
    return { answerTokens: ['to', 'the', 'door'], completedSentence: 'to the door', confidence: 1 };
  });
  assert.deepEqual(Array.from(assembly.actions, action => action.id), ['to', 'the', 'door']);
  assert.equal(assemblyCalls, 1);
  const proposal = { actions: [{ type: 'fill', id: 'field', value: 'six apples' }], confidence: .99 };
  const typedApples = { ...apples, exerciseType: 'text_input' };
  for (const review of [
    { independentAnswer: 'six apples', approved: false, confidence: 1 },
    { independentAnswer: 'seven apples', approved: true, confidence: .85 },
    { independentAnswer: 'six apples', approved: true, confidence: 1.1 },
    { independentAnswer: 'six apples', approved: true },
    { approved: true, confidence: .5 },
    {}
  ]) {
    await assert.rejects(() => context.verifyBeforeExecution(typedApples, proposal, 'test', async () => review), /ERRO 321/);
  }
  let reviewPrompt = '';
  const verified = await context.verifyBeforeExecution(typedApples, proposal, 'test', async (prompt, _model, schema, _system, runtime) => {
    reviewPrompt = prompt;
    assert.deepEqual(Object.keys(schema.properties), ['independentAnswer', 'approved', 'confidence', 'note'],
      'o revisor deve escrever a própria resposta antes de aprovar');
    assert.equal(runtime.think, true);
    return { independentAnswer: 'Six apples.', approved: true, confidence: .6 };
  });
  assert.match(reviewPrompt, /PROPOSED_ANSWER_TEXT:\n"six apples"/, 'o revisor deve ver o texto, não só o ID');
  assert.equal(verified.independentlyReviewed, true);
  assert.equal(verified.reviewAgreed, true, 'resposta independente igual aprova sem depender da confiança declarada');
  const paraphrase = await context.verifyBeforeExecution(typedApples, proposal, 'test', async () =>
    ({ independentAnswer: 'half a dozen apples', approved: true, confidence: .92 }));
  assert.equal(paraphrase.reviewAgreed, false, 'redação diferente aprovada exige confiança alta');

  // Schemas: Ollama gera as chaves na ordem do schema; a frase vem antes da resposta.
  const order = (name) => Array.from(vm.runInContext(`Object.keys(${name}.properties)`, context));
  assert.deepEqual(order('WORD_BANK_SCHEMA').slice(0, 3), ['reasoning', 'completedSentence', 'answerTokens']);
  assert.deepEqual(order('MULTIPLE_CHOICE_SCHEMA').slice(0, 3), ['reasoning', 'completedSentence', 'selectedText']);
  assert.deepEqual(order('TEXT_ANSWER_SCHEMA').slice(0, 2), ['reasoning', 'answerText']);
  for (const name of ['WORD_BANK_SCHEMA', 'MULTIPLE_CHOICE_SCHEMA', 'TEXT_ANSWER_SCHEMA']) {
    assert.deepEqual(order(name).slice(-2), ['confidence', 'note'], `${name}: confiança deve vir depois da resposta`);
  }

  // Revisão condicional que confirma a primeira resposta dispensa a terceira chamada.
  const choiceSnapshot = {
    clientVersion: vm.runInContext('DuoSolverShared.VERSION', context),
    exerciseType: 'multiple_choice', mistakeCount: 1, retryLevel: 0, rejectedAnswers: [],
    challengePromptLines: ['Complete the sentence:', 'She ___ happy.'], pageText: 'She ___ happy.',
    multipleChoiceOptions: [{ id: 'a', text: 'is' }, { id: 'b', text: 'are' }]
  };
  let choiceCalls = 0;
  const choice = await context.solveMultipleChoice(choiceSnapshot, 'test', 'test', async () => {
    choiceCalls += 1;
    return { reasoning: '', completedSentence: 'She is happy.', selectedText: 'is', confidence: .9, note: '' };
  });
  assert.equal(choiceCalls, 2);
  assert.equal(choice.reviewAgreed, true);
})();

context.accentTokens = [{ id: 'accent', text: 'está' }, { id: 'plain', text: 'esta' }];
assert.equal(vm.runInContext("mapAnswerTokens(['esta'], accentTokens)[0].id", context), 'plain');
assert.equal(vm.runInContext("mapLearnedAnswer('esta', accentTokens)[0].id", context), 'plain');
assert.equal(vm.runInContext("findLearnedOption('She was happy, but now she is sad.', [{id:'a',text:'was'}, {id:'b',text:'is'}])", context), null);

context.entityTokens = [{ id: 'do', text: 'do' }, { id: 'the', text: 'the' }];
assert.equal(vm.runInContext("mapAnswerTokens(['do &#x20;', 'the'], entityTokens)[0].id", context), 'do');
assert.deepEqual(
  JSON.parse(JSON.stringify(vm.runInContext("findUnavailableAnswerTokens(['do &#x20;', 'missing'], entityTokens)", context))),
  ['missing']
);
