const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const packageJson = JSON.parse(read("package.json"));
const content = read("content.js");
const popup = read("popup.js");
const shared = read("shared.js");
const readme = read("README.md");
const changelog = read("CHANGELOG.md");

assert.equal(manifest.version, packageJson.version, "manifesto e package.json devem ter a mesma versão");
assert.ok(manifest.permissions.includes("alarms"), "a coleta periódica precisa da permissão alarms");
assert.match(shared, new RegExp(`const VERSION = "${manifest.version.replace(/\./g, "\\.")}";`), "shared.js deve acompanhar a versão do manifesto");
assert.match(readme, new RegExp(`^## O que a versão ${manifest.version.replace(/\./g, "\\.")} faz$`, "m"), "README.md deve acompanhar a versão do manifesto");
assert.match(changelog, new RegExp(`^## ${manifest.version.replace(/\./g, "\\.")}$`, "m"), "CHANGELOG.md deve ter a versão do manifesto no topo");
assert.match(content, /clientVersion: extensionVersion\(\)/, "o conteúdo deve obter a versão do manifesto em tempo de execução");
assert.match(content, /targetLanguage/, "o conteúdo deve transmitir o idioma-alvo do exercício");
assert.match(popup, /performanceReport/, "o exportador deve incluir o relatório de desempenho");
assert.match(popup, /APAGAR MEMÓRIA/,
  "o apagamento da memória deve exigir confirmação explícita");
assert.deepEqual(
  manifest.content_scripts[0].js,
  ["shared.js", "content-dom.js", "content-classifier.js", "content-feedback.js", "content-writing.js", "content.js"],
  "módulos do content script devem ser carregados na ordem de dependência"
);
assert.equal(manifest.host_permissions.includes("http://localhost:11434/*"), false);
assert.equal(manifest.host_permissions.includes("http://127.0.0.1:11434/*"), true);
assert.equal(content.includes("data-duosolver-id"), false, "não gravar identificadores no DOM do site");
assert.equal(/runnerState/.test(content), false, "estado de execução não deve voltar ao storage global");
assert.equal(/\"value\"\s+in\s+/.test(content), false, "não aceitar campos pelo fallback genérico de value");
assert.match(content, /DOM\.isSensitiveInput\(element\)/, "senhas devem ser excluídas dos candidatos do modelo");
assert.match(popup, /sender\.tab\?\.id !== activeTabId/, "painel deve ignorar estado de outras abas");

console.log("project integrity tests: ok");
