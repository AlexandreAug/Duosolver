const model = document.querySelector("#model");
const target = document.querySelector("#target");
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
    throw new Error("Abra uma atividade do Duolingo nesta aba.");
  }
  return tab;
}

async function sendToDuolingo(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (cause) {
    if (/receiving end does not exist|could not establish connection/i.test(cause.message)) {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      return chrome.tabs.sendMessage(tabId, message);
    }
    throw cause;
  }
}

function renderState(state = {}) {
  const running = Boolean(state.running);
  const monitoring = Boolean(state.monitoringEnabled ?? monitoringToggle.checked);
  const completed = Number(state.completed) || 0;
  const correct = Math.min(completed, Math.max(0, Number(state.correct) || 0));
  const percentage = completed ? Math.round((correct / completed) * 100) : 0;
  startButton.textContent = state.paused ? "Continuar" : "Iniciar";
  startButton.dataset.mode = state.paused ? "resume" : "start";
  status.textContent = state.status || (running ? "Executando" : "Parado");
  progress.textContent = `${correct}/${completed} (${percentage}%)`;
  statusDot.className = `dot${running ? " running" : (monitoring ? " monitoring" : "")}${state.error ? " error" : ""}`;
  error.textContent = state.error || "";
}

async function saveSettings() {
  const selectedModel = model.value.trim();
  if (!selectedModel) throw new Error("Informe o nome do modelo local.");
  await chrome.storage.local.set({ ollamaModel: selectedModel, target: 0 });
  return selectedModel;
}

async function load() {
  const saved = await chrome.storage.local.get({
    ollamaModel: "qwen3:14b",
    fontScale: 100,
    monitoringEnabled: false,
    runnerState: {}
  });
  applyFontScale(saved.fontScale, false);
  const legacyModels = new Set(["gemma3:4b", "qwen3:4b"]);
  model.value = legacyModels.has(saved.ollamaModel) ? "qwen3:14b" : saved.ollamaModel;
  if (legacyModels.has(saved.ollamaModel)) {
    await chrome.storage.local.set({ ollamaModel: "qwen3:14b" });
  }
  target.value = "∞";
  monitoringToggle.checked = Boolean(saved.monitoringEnabled);
  renderState({
    ...saved.runnerState,
    monitoringEnabled: saved.monitoringEnabled,
    status: saved.monitoringEnabled && !saved.runnerState.running && !saved.runnerState.paused
      ? "Monitorando atividade manual"
      : saved.runnerState.status
  });
}

monitoringToggle.addEventListener("change", async () => {
  const monitoringEnabled = monitoringToggle.checked;
  await chrome.storage.local.set({ monitoringEnabled });
  if (!monitoringEnabled) {
    status.textContent = "Monitoramento desativado";
    statusDot.className = "dot";
  } else {
    status.textContent = "Monitorando atividade manual";
    statusDot.className = "dot monitoring";
  }
});

document.querySelector("#testOllama").addEventListener("click", async () => {
  error.textContent = "";
  status.textContent = "Testando Ollama";
  try {
    const selectedModel = await saveSettings();
    const response = await chrome.runtime.sendMessage({ type: "DUOSOLVER_TEST_OLLAMA", model: selectedModel });
    if (!response?.ok) throw new Error(response?.error || "Ollama indisponível.");
    status.textContent = "Ollama conectado";
    error.textContent = `Modelo disponível: ${response.model}`;
  } catch (cause) {
    status.textContent = "Ollama desconectado";
    statusDot.className = "dot error";
    error.textContent = cause.message;
  }
});

startButton.addEventListener("click", async () => {
  error.textContent = "";
  try {
    const tab = await activeDuolingoTab();
    if (startButton.dataset.mode === "resume") {
      const response = await sendToDuolingo(tab.id, { type: "DUOSOLVER_RESUME" });
      if (!response?.ok) throw new Error(response?.error || "Não foi possível continuar.");
      renderState(response.state);
      return;
    }
    await saveSettings();
    const test = await chrome.runtime.sendMessage({ type: "DUOSOLVER_TEST_OLLAMA", model: model.value.trim() });
    if (!test?.ok) throw new Error(test?.error || "Ollama indisponível.");
    const response = await sendToDuolingo(tab.id, { type: "DUOSOLVER_START", target: 0 });
    if (!response?.ok) throw new Error(response?.error || "Não foi possível iniciar.");
    renderState(response.state);
  } catch (cause) {
    error.textContent = cause.message;
  }
});

document.querySelector("#stop").addEventListener("click", async () => {
  try {
    const tab = await activeDuolingoTab();
    const response = await sendToDuolingo(tab.id, { type: "DUOSOLVER_STOP" });
    renderState(response?.state);
  } catch (cause) {
    error.textContent = cause.message;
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
  if (area === "local" && changes.runnerState) renderState(changes.runnerState.newValue);
  if (area === "local" && changes.monitoringEnabled) {
    monitoringToggle.checked = Boolean(changes.monitoringEnabled.newValue);
  }
});

load();
