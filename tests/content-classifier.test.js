const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = vm.createContext({ console });
vm.runInContext(
  fs.readFileSync(path.join(__dirname, "..", "content-classifier.js"), "utf8"),
  context,
  { filename: "content-classifier.js" }
);

const classify = (fixture) => {
  context.fixture = fixture;
  return vm.runInContext("DuoSolverClassifier.classifyExercise(fixture)", context);
};

assert.equal(classify({ writable: true, translationPrompt: true }), "text_input");
assert.equal(classify({ writable: true, clozePrompt: true }), "text_input");
assert.equal(classify({ choicePrompt: true, optionCount: 3 }), "multiple_choice");
assert.equal(classify({ optionCount: 3 }), "multiple_choice", "opções explícitas de histórias também são textuais");
assert.equal(classify({ translationPrompt: true, wordBankCount: 9 }), "word_bank");
assert.equal(classify({ audioWordBankPrompt: true, wordBankCount: 3 }), 'word_bank');
assert.equal(classify({ audioWordBankPrompt: true, wordBankCount: 1 }), 'word_bank');
assert.equal(classify({ audioWordBankPrompt: true, wordBankCount: 0 }), 'general');
assert.equal(classify({ clozePrompt: true, wordBankCount: 9 }), "word_bank");
assert.equal(classify({ writable: true, phraseBankPrompt: true, clozePrompt: true, wordBankCount: 6 }), "word_bank");
assert.equal(classify({ optionCount: 1 }), "general");
assert.equal(classify({ translationPrompt: false, wordBankCount: 8 }), "general");
assert.equal(classify({ matchingPrompt: true, matchingCardCount: 10 }), "matching");
assert.equal(classify({ matchingPrompt: true, matchingCardCount: 3 }), "general");
assert.equal(classify({ choicePrompt: true, optionCount: 3 }), "multiple_choice", "perguntas de história com caixas também são alternativas");

console.log("content classifier tests: ok");

assert.equal(classify({ writable: true }), 'text_input', 'an unfamiliar instruction must not hide a real writing field');
