const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = vm.createContext({ console });
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "shared.js"), "utf8"), context);

assert.equal(context.DuoSolverShared.formatError(new Error('Falha externa.')), 'ERRO 900 - Falha externa.');
assert.equal(context.DuoSolverShared.formatError('ERRO 308 - Lacuna inválida.'), 'ERRO 308 - Lacuna inválida.');
assert.equal(context.DuoSolverShared.formatError(null), 'ERRO 900 - Erro desconhecido.');
assert.equal(context.DuoSolverShared.detectTextLanguage(['', 'I left.']), 'English');
assert.equal(context.DuoSolverShared.detectTextLanguage(['We need', '.']), 'English');

context.left = "Escreva em português | This test is too hard";
context.same = "escreva em portugues this test is too hard";
context.other = "Select the correct meaning | squirrel";
assert.equal(vm.runInContext("DuoSolverShared.normalizePhrase('Às vezes!')", context), "as vezes");
assert.equal(vm.runInContext("DuoSolverShared.detectTargetLanguage(['Escreva isto em inglês:', 'O cachorro é pequeno.'])", context), "English");
assert.equal(vm.runInContext("DuoSolverShared.detectTargetLanguage(['Escreva em português:', 'This test is too hard.'])", context), "Portuguese");
assert.equal(vm.runInContext("DuoSolverShared.detectTextLanguage(['She\\'s really sad', '.'])", context), "English");
assert.equal(vm.runInContext("DuoSolverShared.detectTextLanguage(['Ela está realmente triste', '.'])", context), "Portuguese");
assert.ok(vm.runInContext("DuoSolverShared.tokenSimilarity(left, same)", context) > 0.9);
assert.ok(vm.runInContext("DuoSolverShared.tokenSimilarity(left, other)", context) < 0.2);

context.descriptor = {
  exerciseType: "word_bank",
  sourceSignature: "escreva em portugues this test is too hard",
  contextSignature: "",
  direction: "to-pt"
};
context.records = [
  {
    exerciseType: "word_bank",
    sourceSignature: "escreva em portugues this test is very hard",
    contextSignature: "",
    direction: "to-pt",
    challenge: "This test is very hard",
    answer: "Esta prova é muito difícil"
  },
  {
    exerciseType: "multiple_choice",
    sourceSignature: "select squirrel",
    direction: "to-pt",
    answer: "esquilo"
  }
];
assert.deepEqual(
  JSON.parse(JSON.stringify(vm.runInContext(
    "DuoSolverShared.rankLearningExamples(records, descriptor, '', 4)", context
  ))),
  [{ challenge: "This test is very hard", answer: "Esta prova é muito difícil" }]
);

console.log("shared tests: ok");
