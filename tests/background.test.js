const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
const context = vm.createContext({
  chrome: {
    runtime: { onMessage: { addListener() {} } },
    storage: { local: { get: async () => ({}), set: async () => {} } }
  },
  console,
  fetch,
  structuredClone
});
vm.runInContext(source, context);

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

context.fastClozeSnapshot = {
  challengePromptLines: [
    "Complete a frase:",
    "Limonada é melhor do que refrigerante, na minha opinião."
  ],
  writableElement: { context: { before: "Lemonade is better than soda,", after: "." } },
  rejectedAnswers: [],
  mistakeCount: 0,
  storyMode: false
};
assert.equal(vm.runInContext("shouldUseFastCloze(fastClozeSnapshot)", context), true);
context.fastClozeSnapshot.rejectedAnswers = ["in mine opinion"];
assert.equal(vm.runInContext("shouldUseFastCloze(fastClozeSnapshot)", context), false);

context.fastWordBankSnapshot = {
  rejectedAnswers: [],
  mistakeCount: 0,
  storyMode: false
};
context.fastWordBankLines = ["Escreva em português:", "This test is too hard!"];
context.fastWordBankTokens = ["demais", "prova", "teste", "Essa", "difícil", "está", "esta", "aqui", "Com"]
  .map((text, index) => ({ id: `word-${index}`, text }));
assert.equal(vm.runInContext(
  "shouldUseFastWordBank(fastWordBankSnapshot, fastWordBankLines, fastWordBankTokens)", context
), true);
assert.equal(vm.runInContext(
  "extractWordBankSourceText(fastWordBankLines)", context
), "This test is too hard!");
context.incompleteFastTokens = ["Essa", "prova", "está", "difícil"];
assert.deepEqual(
  JSON.parse(JSON.stringify(vm.runInContext(
    "enforceFastWordBankPatterns(incompleteFastTokens, 'This test is too hard!', fastWordBankTokens, fastWordBankLines)",
    context
  ))),
  ["Essa", "prova", "está", "difícil", "demais"]
);
context.fastWordBankSnapshot.rejectedAnswers = ["Essa prova está demais difícil"];
assert.equal(vm.runInContext(
  "shouldUseFastWordBank(fastWordBankSnapshot, fastWordBankLines, fastWordBankTokens)", context
), false);

context.capitalizedTokens = [
  { id: "one", text: "família" },
  { id: "two", text: "Nossa" },
  { id: "three", text: "reunião" }
];
assert.equal(vm.runInContext("findUniqueCapitalizedToken(capitalizedTokens).text", context), "Nossa");
context.unorderedAnswer = ["família", "Nossa", "reunião"];
assert.deepEqual(
  JSON.parse(JSON.stringify(vm.runInContext(
    "prioritizeCapitalizedStart(unorderedAnswer, findUniqueCapitalizedToken(capitalizedTokens))",
    context
  ))),
  ["Nossa", "família", "reunião"]
);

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
