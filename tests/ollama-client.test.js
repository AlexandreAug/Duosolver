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
  const bodies = [];
  let reply = {};
  const fakeFetch = async (_url, options = {}) => {
    bodies.push(JSON.parse(options.body));
    return { status: 200, ok: true, json: async () => reply };
  };
  const chatContext = vm.createContext({ console, fetch: fakeFetch, AbortController, setTimeout, clearTimeout });
  for (const file of ["shared.js", "background-ollama.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), chatContext, { filename: file });
  }
  const metrics = [];
  chatContext.onMetrics = (value) => metrics.push(value);
  reply = { message: { content: '{"answerText":"ok"}' }, done_reason: "stop", prompt_eval_count: 900, eval_count: 40, load_duration: 2.5e9, total_duration: 3e9 };
  await vm.runInContext("DuoSolverOllama.request('x', 'qwen3:14b', {}, 'sys', { think: false, numPredict: 500, numCtx: 4096, onMetrics })", chatContext);
  await vm.runInContext("DuoSolverOllama.request('x', 'qwen3:14b', {}, 'sys', { think: true, numPredict: 1200, onMetrics })", chatContext);
  assert.equal(bodies[0].options.num_ctx, bodies[1].options.num_ctx, "num_ctx fixo evita recarregar o modelo entre chamadas");
  assert.equal(bodies[0].options.num_ctx, 8192);
  assert.equal(bodies[0].options.temperature, 0);
  assert.equal(bodies[1].options.temperature, 0.6, "modo thinking do Qwen3 não deve usar decodificação gulosa");
  assert.equal(bodies[1].options.top_k, 20);
  assert.ok(bodies[1].options.num_predict >= 4096, "o raciocínio precisa de orçamento próprio de tokens");
  assert.equal(metrics[0].loadMs, 2500);
  assert.equal(metrics[0].promptTokens, 900);
  reply = { message: { content: '{"answerText":"o' }, done_reason: "length" };
  await assert.rejects(
    vm.runInContext("DuoSolverOllama.request('x', 'qwen3:14b', {}, 'sys', {})", chatContext),
    (error) => error.name === "OllamaTruncatedError" && /ERRO 213/.test(error.message)
  );
  reply = { message: { content: '{"answerText":' }, done_reason: "stop" };
  await assert.rejects(
    vm.runInContext("DuoSolverOllama.request('x', 'qwen3:14b', {}, 'sys', {})", chatContext),
    (error) => error.name === "OllamaFormatError"
  );
  console.log("Ollama timeout/cancellation tests: ok");
})();
