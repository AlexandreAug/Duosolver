const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

module.exports = (async () => {
  const abortingFetch = (_url, options = {}) => new Promise((_resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  const context = vm.createContext({
    console,
    fetch: abortingFetch,
    AbortController,
    setTimeout,
    clearTimeout
  });
  for (const file of ["shared.js", "background-ollama.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }

  context.execution = vm.runInContext("DuoSolverOllama.begin(7, 'request-1')", context);
  assert.equal(context.execution.signal.aborted, false);
  assert.equal(vm.runInContext("DuoSolverOllama.cancel(7, 'request-1')", context), true);
  assert.equal(context.execution.signal.aborted, true);

  context.first = vm.runInContext("DuoSolverOllama.begin(8, 'first')", context);
  context.otherTab = vm.runInContext("DuoSolverOllama.begin(9, 'other-tab')", context);
  context.second = vm.runInContext("DuoSolverOllama.begin(8, 'second')", context);
  assert.equal(context.first.signal.aborted, true, "nova solicitação deve substituir a anterior na mesma aba");
  assert.equal(context.second.signal.aborted, false);
  assert.equal(context.otherTab.signal.aborted, false, "uma aba não deve cancelar a outra");
  assert.equal(vm.runInContext("DuoSolverOllama.cancel(8, 'wrong-id')", context), false);
  assert.equal(context.second.signal.aborted, false);

  await assert.rejects(
    vm.runInContext("DuoSolverOllama.testModel('qwen3:14b', { timeoutMs: 5 })", context),
    (error) => error.name === "OllamaTimeoutError"
  );
  console.log("Ollama timeout/cancellation tests: ok");
})();
