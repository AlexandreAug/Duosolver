(() => {
  if (globalThis.DuoSolverOllama) return;

  const OLLAMA_URL = "http://127.0.0.1:11434";
  const activeByTab = new Map();

  function begin(tabId, requestId) {
    const key = Number.isInteger(tabId) ? tabId : "extension";
    activeByTab.get(key)?.controller.abort("superseded");
    const controller = new AbortController();
    const execution = { key, requestId: String(requestId || ""), controller };
    activeByTab.set(key, execution);
    return {
      signal: controller.signal,
      finish() {
        if (activeByTab.get(key) === execution) activeByTab.delete(key);
      }
    };
  }

  function cancel(tabId, requestId = "") {
    const key = Number.isInteger(tabId) ? tabId : "extension";
    const execution = activeByTab.get(key);
    if (!execution || (requestId && execution.requestId !== String(requestId))) return false;
    execution.controller.abort("user-cancelled");
    activeByTab.delete(key);
    return true;
  }

  function timedSignal(parentSignal, timeoutMs) {
    const controller = new AbortController();
    let timedOut = false;
    const forwardAbort = () => controller.abort(parentSignal?.reason || "cancelled");
    if (parentSignal?.aborted) forwardAbort();
    else parentSignal?.addEventListener?.("abort", forwardAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort("timeout");
    }, timeoutMs);
    return {
      signal: controller.signal,
      didTimeOut: () => timedOut,
      cleanup() {
        clearTimeout(timer);
        parentSignal?.removeEventListener?.("abort", forwardAbort);
      }
    };
  }

  async function fetchJson(path, init = {}, runtime = {}) {
    const timed = timedSignal(runtime.signal, runtime.timeoutMs ?? 90000);
    try {
      const response = await fetch(`${OLLAMA_URL}${path}`, { ...init, signal: timed.signal });
      const data = await response.json().catch(() => ({}));
      if (response.status === 403) {
        throw new Error("ERRO 200 - O Ollama bloqueou a extensão (HTTP 403). Configure OLLAMA_ORIGINS e reinicie completamente o Ollama.");
      }
      if (!response.ok) throw new Error(`ERRO 211 - ${data.error || `Ollama respondeu com HTTP ${response.status}.`}`);
      return { response, data };
    } catch (cause) {
      if (timed.didTimeOut()) {
        const error = new Error("ERRO 201 - O Ollama excedeu o tempo máximo desta análise.");
        error.name = "OllamaTimeoutError";
        throw error;
      }
      if (timed.signal.aborted || runtime.signal?.aborted) {
        const error = new Error("ERRO 202 - Análise local cancelada.");
        error.name = "AbortError";
        throw error;
      }
      throw cause;
    } finally {
      timed.cleanup();
    }
  }

  async function testModel(requestedModel, runtime = {}) {
    const { data } = await fetchJson("/api/tags", {}, { ...runtime, timeoutMs: runtime.timeoutMs ?? 10000 });
    const names = (data.models || []).map((item) => item.name);
    const model = requestedModel || globalThis.DuoSolverShared?.MODELS?.accurate || "qwen3:14b";
    const present = names.some((name) => name === model || name.replace(/:latest$/, "") === model.replace(/:latest$/, ""));
    if (!present) throw new Error(`ERRO 203 - Ollama está ativo, mas falta o modelo ${model}. Execute: ollama pull ${model}`);
    return { model };
  }

  // Every call to the same model must use the same context size: Ollama
  // restarts the model runner when num_ctx changes between requests, which
  // costs seconds per exercise. 8192 also fits pageText + storyContext.
  const NUM_CTX = 8192;
  const THINK_NUM_PREDICT = 4096;

  // Qwen3 recommends sampling (not greedy decoding) in thinking mode; greedy
  // decoding makes the reasoning loop until num_predict cuts the answer off.
  function samplingOptions(think) {
    return think
      ? { temperature: 0.6, top_p: 0.95, top_k: 20 }
      : { temperature: 0 };
  }

  function callMetrics(model, think, data) {
    const ms = (value) => Math.round((Number(value) || 0) / 1e6);
    return {
      model, think: Boolean(think),
      promptTokens: Number(data?.prompt_eval_count) || 0,
      outputTokens: Number(data?.eval_count) || 0,
      loadMs: ms(data?.load_duration),
      totalMs: ms(data?.total_duration),
      doneReason: String(data?.done_reason || "")
    };
  }

  async function request(input, ollamaModel, schema, systemPrompt, runtime = {}) {
    const think = Boolean(runtime.think);
    const numPredict = think ? Math.max(runtime.numPredict ?? 0, THINK_NUM_PREDICT) : (runtime.numPredict ?? 700);
    const { data } = await fetchJson("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ollamaModel,
        stream: false,
        think,
        format: schema,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: typeof input === "string" ? input : JSON.stringify(input) }
        ],
        options: {
          ...samplingOptions(think),
          num_ctx: NUM_CTX,
          num_predict: numPredict
        },
        keep_alive: runtime.keepAlive ?? (runtime.fast ? "5m" : "20m")
      })
    }, {
      signal: runtime.signal,
      timeoutMs: runtime.timeoutMs ?? (runtime.fast ? 30000 : think ? 150000 : 90000)
    });

    const metrics = callMetrics(ollamaModel, think, data);
    try { runtime.onMetrics?.(metrics); } catch (_cause) { /* Metrics must never break a solve. */ }
    if (metrics.doneReason === "length") {
      const error = new Error("ERRO 213 - O modelo local atingiu o limite de tokens antes de terminar a resposta.");
      error.name = "OllamaTruncatedError";
      throw error;
    }
    const raw = data?.message?.content;
    if (!raw) throw new Error("ERRO 204 - O modelo local não devolveu uma solução.");
    try {
      return JSON.parse(raw);
    } catch (_cause) {
      const error = new Error("ERRO 212 - O modelo local devolveu uma resposta JSON inválida.");
      error.name = "OllamaFormatError";
      throw error;
    }
  }

  globalThis.DuoSolverOllama = Object.freeze({ begin, cancel, testModel, request, NUM_CTX });
})();
