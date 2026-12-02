const model = document.querySelector("#model");
const status = document.querySelector("#status");
const progress = document.querySelector("#progress");
const statusDot = document.querySelector("#statusDot");
const error = document.querySelector("#error");
const startButton = document.querySelector("#start");
const fontDecrease = document.querySelector("#fontDecrease");
const fontIncrease = document.querySelector("#fontIncrease");
const fontScaleValue = document.querySelector("#fontScaleValue");
const versionLabel = document.querySelector("#versionLabel");
const monitoringToggle = document.querySelector("#monitoringToggle");
const clearMemoryButton = document.querySelector("#clearMemory");
const clearMemoryConfirm = document.querySelector("#clearMemoryConfirm");
const clearMemoryPhrase = document.querySelector("#clearMemoryPhrase");
const clearMemoryNext = document.querySelector("#clearMemoryNext");
const clearMemoryCancel = document.querySelector("#clearMemoryCancel");
const clearMemoryFinalConfirm = document.querySelector("#clearMemoryFinalConfirm");
const clearMemoryFinalPhrase = document.querySelector("#clearMemoryFinalPhrase");
const clearMemoryFinalButton = document.querySelector("#clearMemoryFinalButton");
const performanceAccuracy = document.querySelector("#performanceAccuracy");
const performanceFailures = document.querySelector("#performanceFailures");
const performanceThinking = document.querySelector("#performanceThinking");
const performanceDuration = document.querySelector("#performanceDuration");
const performanceCorrections = document.querySelector("#performanceCorrections");
const performanceTrend = document.querySelector("#performanceTrend");
const performanceWindow = document.querySelector("#performanceWindow");
const { MESSAGES, MODELS } = DuoSolverShared;
let activeTabId = null;
let lastState = {};
let refreshToken = 0;

versionLabel.textContent = `v${chrome.runtime.getManifest().version}`;

function applyFontScale(value, persist = true) {
  const scale = Math.min(150, Math.max(80, Math.round(Number(value) / 10) * 10 || 100));
  document.documentElement.style.setProperty("--font-scale", String(scale / 100));
  fontScaleValue.textContent = `${scale}%`;
  fontDecrease.disabled = scale <= 80;
  fontIncrease.disabled = scale >= 150;
  if (persist) chrome.storage.local.set({ fontScale: scale });
  return scale;
}

async function activeDuolingoTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("https://www.duolingo.com/")) {
    throw new Error("ERRO 100 - Abra uma atividade do Duolingo nesta aba.");
  }
  return tab;
}

async function sendToDuolingo(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (cause) {
    if (/receiving end does not exist|could not establish connection/i.test(cause.message)) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["shared.js", "content-dom.js", "content-classifier.js", "content-feedback.js", "content-writing.js", "content.js"]
      });
      return chrome.tabs.sendMessage(tabId, message);
    }
    throw cause;
  }
}

function renderState(state = {}) {
  lastState = state;
  startButton.disabled = Boolean(state.running);
  const running = Boolean(state.running);
  const monitoring = Boolean(state.monitoringEnabled ?? monitoringToggle.checked);
  monitoringToggle.checked = monitoring;
  const completed = Number(state.completed) || 0;
  const correct = Math.min(completed, Math.max(0, Number(state.correct) || 0));
  const percentage = completed ? Math.round((correct / completed) * 100) : 0;
  startButton.textContent = state.paused ? "Continuar" : "Iniciar";
  startButton.dataset.mode = state.paused ? "resume" : "start";
  status.textContent = state.status || (running ? "Executando" : "Parado");
  progress.textContent = `${correct}/${completed} (${percentage}%)`;
  statusDot.className = `dot${running ? " running" : (monitoring ? " monitoring" : "")}${state.error ? " error" : ""}`;
  error.textContent = state.error ? DuoSolverShared.formatError(state.error) : "";
}

async function saveSettings() {
  const selectedModel = model.value.trim();
  if (!selectedModel) throw new Error("ERRO 101 - Informe o nome do modelo local.");
  await chrome.storage.local.set({ ollamaModel: selectedModel });
  return selectedModel;
}

async function load() {
  const saved = await chrome.storage.local.get({
    ollamaModel: MODELS.accurate,
    fontScale: 100,
    monitoringEnabled: true
  });
  applyFontScale(saved.fontScale, false);
  model.value = saved.ollamaModel || MODELS.accurate;
  await chrome.storage.local.remove(["target", "runnerState"]);
  monitoringToggle.checked = Boolean(saved.monitoringEnabled);
  await refreshActiveTab();
}

async function refreshActiveTab() {
  const token = ++refreshToken;
  try {
    const tab = await activeDuolingoTab();
    if (token !== refreshToken) return;
    activeTabId = tab.id;
    const response = await sendToDuolingo(tab.id, { type: MESSAGES.getState });
    if (token !== refreshToken) return;
    renderState(response?.state);
  } catch (_cause) {
    if (token !== refreshToken) return;
    activeTabId = null;
    renderState({
      monitoringEnabled: monitoringToggle.checked,
      status: monitoringToggle.checked ? "Monitorando atividade manual" : "Parado"
    });
  }
}

monitoringToggle.addEventListener("change", async () => {
  const monitoringEnabled = monitoringToggle.checked;
  await chrome.storage.local.set({ monitoringEnabled });
  renderState({ ...lastState, monitoringEnabled,
    status: lastState.running || lastState.paused ? lastState.status : monitoringEnabled ? 'Monitorando atividade manual' : 'Parado' });
});

document.querySelector("#testOllama").addEventListener("click", async () => {
  error.textContent = "";
  status.textContent = "Testando Ollama";
  try {
    const selectedModel = await saveSettings();
    const response = await chrome.runtime.sendMessage({ type: MESSAGES.testOllama, model: selectedModel });
    if (!response?.ok) throw new Error(response?.error || "Ollama indisponível.");
    status.textContent = "Ollama conectado";
    status.textContent = `Ollama conectado: ${response.model}`;
  } catch (cause) {
    status.textContent = "Ollama desconectado";
    statusDot.className = "dot error";
    error.textContent = DuoSolverShared.formatError(cause);
  }
});

startButton.addEventListener("click", async () => {
  error.textContent = "";
  try {
    const tab = await activeDuolingoTab();
    if (startButton.dataset.mode === "resume") {
      await saveSettings();
      const response = await sendToDuolingo(tab.id, { type: MESSAGES.resume });
      if (!response?.ok) throw new Error(response?.error || "Não foi possível continuar.");
      renderState(response.state);
      return;
    }
    await saveSettings();
    const test = await chrome.runtime.sendMessage({ type: MESSAGES.testOllama, model: model.value.trim() });
    if (!test?.ok) throw new Error(test?.error || "Ollama indisponível.");
    activeTabId = tab.id;
    const response = await sendToDuolingo(tab.id, { type: MESSAGES.start });
    if (!response?.ok) throw new Error(response?.error || "Não foi possível iniciar.");
    renderState(response.state);
  } catch (cause) {
    error.textContent = DuoSolverShared.formatError(cause);
  }
});

document.querySelector("#stop").addEventListener("click", async () => {
  try {
    const tab = await activeDuolingoTab();
    activeTabId = tab.id;
    const response = await sendToDuolingo(tab.id, { type: MESSAGES.stop });
    renderState(response?.state);
  } catch (cause) {
    error.textContent = DuoSolverShared.formatError(cause);
  }
});

fontDecrease.addEventListener("click", () => {
  const current = Number.parseInt(fontScaleValue.textContent, 10) || 100;
  applyFontScale(current - 10);
});

fontIncrease.addEventListener("click", () => {
  const current = Number.parseInt(fontScaleValue.textContent, 10) || 100;
  applyFontScale(current + 10);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.monitoringEnabled) {
    monitoringToggle.checked = Boolean(changes.monitoringEnabled.newValue);
  }
});

chrome.tabs.onActivated?.addListener(() => {
  refreshActiveTab().catch(() => {});
});

chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
  if (tabId !== activeTabId || (!changeInfo.status && !changeInfo.url)) return;
  refreshActiveTab().catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== MESSAGES.stateUpdate || sender.tab?.id !== activeTabId) return;
  renderState(message.state);
});

load().catch((cause) => {
  status.textContent = "Falha ao carregar";
  statusDot.className = "dot error";
  error.textContent = DuoSolverShared.formatError(cause, 109);
});

async function refreshMemoryStats() {
  const { duolingoCorrections = {}, solverDiagnostics = [] } = await chrome.storage.local.get({ duolingoCorrections: {}, solverDiagnostics: [] });
  const records = Object.values(duolingoCorrections).filter((record) => record.schemaVersion === 4);
  const last = solverDiagnostics.at(-1);
  document.querySelector('#memoryStats').textContent = records.length + ' exercícios na memória' +
    (last ? ' · Última análise: ' + (last.durationMs / 1000).toFixed(1) + ' s / ' + last.calls + ' consultas' : '');
}

function confirmationText(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLocaleUpperCase();
}

function resetClearMemoryConfirmation() {
  clearMemoryConfirm.hidden = true;
  clearMemoryFinalConfirm.hidden = true;
  clearMemoryPhrase.value = '';
  clearMemoryFinalPhrase.value = '';
  clearMemoryNext.disabled = true;
  clearMemoryFinalButton.disabled = true;
  clearMemoryButton.disabled = false;
}

clearMemoryButton.addEventListener('click', () => {
  clearMemoryButton.disabled = true;
  clearMemoryConfirm.hidden = false;
  clearMemoryFinalConfirm.hidden = true;
  clearMemoryPhrase.focus();
});
clearMemoryPhrase.addEventListener('input', () => {
  clearMemoryNext.disabled = confirmationText(clearMemoryPhrase.value) !== 'APAGAR MEMÓRIA';
});
clearMemoryCancel.addEventListener('click', resetClearMemoryConfirmation);
clearMemoryNext.addEventListener('click', () => {
  if (confirmationText(clearMemoryPhrase.value) !== 'APAGAR MEMÓRIA') return;
  clearMemoryConfirm.hidden = true;
  clearMemoryFinalConfirm.hidden = false;
  clearMemoryFinalPhrase.focus();
});
clearMemoryFinalPhrase.addEventListener('input', () => {
  clearMemoryFinalButton.disabled = confirmationText(clearMemoryFinalPhrase.value) !== 'APAGAR TUDO';
});
clearMemoryFinalCancel.addEventListener('click', resetClearMemoryConfirmation);

function percentage(part, whole) {
  return whole ? `${Math.round((part / whole) * 100)}%` : 'Sem dados';
}

function intervalAccuracy(logs) {
  const feedback = logs.reduce((total, log) => total + (Number(log.feedback) || 0), 0);
  const correct = logs.reduce((total, log) => total + (Number(log.correct) || 0), 0);
  return { feedback, correct, rate: feedback ? correct / feedback : null };
}

function renderPerformanceStats(logs = [], totals = {}) {
  const feedback = Number(totals.feedback) || 0;
  const correct = Number(totals.correct) || 0;
  const solves = Number(totals.solves) || 0;
  const durationMs = Number(totals.durationMs) || 0;
  performanceAccuracy.textContent = `${percentage(correct, feedback)} (${correct}/${feedback})`;
  performanceFailures.textContent = String((Number(totals.failed) || 0) + (Number(totals.incorrect) || 0));
  performanceThinking.textContent = String(Number(totals.thinkingCalls) || 0);
  performanceDuration.textContent = solves ? `${(durationMs / solves / 1000).toFixed(1)} s` : 'Sem dados';
  performanceCorrections.textContent = String(Number(totals.corrections) || 0);

  const recent = intervalAccuracy(logs.slice(-5));
  const previous = intervalAccuracy(logs.slice(-10, -5));
  if (recent.rate === null || previous.rate === null) performanceTrend.textContent = 'Sem dados suficientes';
  else {
    const difference = Math.round((recent.rate - previous.rate) * 100);
    performanceTrend.textContent = difference >= 5 ? `Melhorando (+${difference} p.p.)`
      : difference <= -5 ? `Piorando (${difference} p.p.)` : 'Estável';
  }
  const last = logs.at(-1);
  performanceWindow.textContent = last
    ? `Último intervalo registrado: ${new Date(last.from).toLocaleTimeString()}–${new Date(last.to).toLocaleTimeString()} · ${last.solves || 0} análises · ${last.calls || 0} chamadas ao Ollama.`
    : 'Ainda não há um intervalo de 1 minuto registrado.';
}

async function refreshPerformanceStats() {
  const saved = await chrome.storage.local.get({ solverPerformanceLogs: [], solverPerformanceTotals: {} });
  renderPerformanceStats(saved.solverPerformanceLogs || [], saved.solverPerformanceTotals || {});
}

document.querySelector('#exportMemory').addEventListener('click', async () => {
  try {
    const saved = await chrome.storage.local.get({
      duolingoCorrections: {}, duolingoCorrectionsLegacy: {}, solverDiagnostics: [], lastExerciseDiagnostic: null, lastClozeDiagnostic: null,
      solverPerformanceEvents: [], solverPerformanceLogs: [], solverPerformanceTotals: {}
    });
    saved.performanceReport = {
      generatedAt: new Date().toISOString(),
      description: 'Resumo agregado dos indicadores do modelo e dos intervalos coletados a cada minuto.',
      totals: saved.solverPerformanceTotals,
      minuteLogs: saved.solverPerformanceLogs
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(saved, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'duosolver-memory.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (cause) { error.textContent = DuoSolverShared.formatError(cause); }
});
clearMemoryFinalButton.addEventListener('click', async () => {
  if (confirmationText(clearMemoryFinalPhrase.value) !== 'APAGAR TUDO') return;
  try {
    const response = await chrome.runtime.sendMessage({ type: MESSAGES.clearMemory });
    if (!response?.ok) throw new Error(response?.error || 'Falha ao apagar a memória.');
    resetClearMemoryConfirmation();
    await refreshMemoryStats();
  } catch (cause) { error.textContent = DuoSolverShared.formatError(cause); }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.duolingoCorrections || changes.solverDiagnostics) refreshMemoryStats().catch(() => {});
  if (changes.solverPerformanceLogs || changes.solverPerformanceTotals) refreshPerformanceStats().catch(() => {});
});
refreshMemoryStats().catch(() => {});
refreshPerformanceStats().catch(() => {});
