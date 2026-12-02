// Compara modelos do Ollama com as respostas que o próprio Duolingo confirmou.
//
// Uso (PowerShell, nesta pasta, com o Ollama aberto):
//   node scripts/benchmark-models.js duosolver-memory.json qwen3:14b gemma3:12b
//   node scripts/benchmark-models.js duosolver-memory.json qwen3:14b --think --limit 40
//
// O arquivo é o "Exportar memória e diagnóstico" do painel. Cada frase com
// resposta oficial (ou aceita) vira um caso: o modelo traduz a frase de origem
// e a tradução é comparada com o gabarito. "Exata" exige as mesmas palavras;
// "F1" mede a sobreposição de palavras, porque há traduções corretas diferentes.
const fs = require("node:fs");

const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const NUM_CTX = 8192;
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const positional = args.filter((arg, index) => !arg.startsWith("--") && !["--limit"].includes(args[index - 1]));
const [memoryFile, ...models] = positional;
const limit = Number(option("--limit", 60));
const think = flag("--think");

if (!memoryFile || !models.length) {
  console.error("Uso: node scripts/benchmark-models.js duosolver-memory.json MODELO [MODELO...] [--limit 60] [--think]");
  process.exit(1);
}

const identity = (value) => String(value || "").normalize("NFC").replace(/[‘’]/g, "'")
  .toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").trim();
const words = (value) => identity(value).split(" ").filter(Boolean);
const instructionPattern = /\b(escreva|traduza|translate|write|complete|forme|form|selecione|select|escolha|choose)\b/i;

function loadCases(file) {
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const records = Object.values(saved.duolingoCorrections || {});
  const cases = [];
  for (const record of records) {
    if (!["text_input", "word_bank"].includes(record?.exerciseType)) continue;
    if (!["to-en", "to-pt"].includes(record.direction)) continue;
    const gold = record.officialAnswer || (record.acceptedCount > 0 ? record.answer : "");
    const lines = String(record.challenge || "").split("|").map((line) => line.trim()).filter(Boolean);
    const source = lines.filter((line) => !instructionPattern.test(line)).join(" ");
    if (words(gold).length < 3 || words(source).length < 3) continue;
    // Lacunas guardam só o trecho digitado; compare apenas frases completas.
    if (words(gold).length < Math.floor(words(source).length * 0.5)) continue;
    cases.push({ source, gold, target: record.direction === "to-en" ? "English" : "Portuguese" });
  }
  return cases.slice(0, limit);
}

function f1(predicted, gold) {
  const p = words(predicted);
  const g = words(gold);
  if (!p.length || !g.length) return 0;
  const counts = new Map();
  for (const word of g) counts.set(word, (counts.get(word) || 0) + 1);
  let overlap = 0;
  for (const word of p) {
    if (counts.get(word) > 0) { overlap += 1; counts.set(word, counts.get(word) - 1); }
  }
  if (!overlap) return 0;
  const precision = overlap / p.length;
  const recall = overlap / g.length;
  return (2 * precision * recall) / (precision + recall);
}

async function translate(model, item) {
  const started = Date.now();
  const response = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model, stream: false, think,
      format: {
        type: "object",
        properties: { reasoning: { type: "string", maxLength: 400 }, fullTranslation: { type: "string", maxLength: 600 } },
        required: ["reasoning", "fullTranslation"]
      },
      messages: [
        { role: "system", content: "Translate faithfully and naturally for a language-learning exercise. Return only the requested JSON." },
        { role: "user", content: `TARGET_LANGUAGE: ${item.target}\nSOURCE: ${JSON.stringify(item.source)}\nIn reasoning, list the meaning units in one short sentence. Then write fullTranslation: one natural sentence in TARGET_LANGUAGE that preserves every meaning unit.` }
      ],
      options: think ? { temperature: 0.6, top_p: 0.95, top_k: 20, num_ctx: NUM_CTX, num_predict: 4096 }
        : { temperature: 0, num_ctx: NUM_CTX, num_predict: 700 },
      keep_alive: "10m"
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  let text = "";
  try { text = JSON.parse(data.message?.content || "{}").fullTranslation || ""; } catch (_cause) { text = ""; }
  return {
    text, ms: Date.now() - started,
    tokensPerSecond: data.eval_duration ? data.eval_count / (data.eval_duration / 1e9) : 0,
    truncated: data.done_reason === "length"
  };
}

(async () => {
  const cases = loadCases(memoryFile);
  if (!cases.length) {
    console.error("Nenhuma frase completa com resposta confirmada foi encontrada no arquivo exportado.");
    process.exit(1);
  }
  console.log(`${cases.length} frases, thinking ${think ? "ligado" : "desligado"}.\n`);
  const summary = [];
  for (const model of models) {
    await translate(model, cases[0]).catch(() => {}); // aquecimento: carrega o modelo na GPU
    let exact = 0, f1Sum = 0, msSum = 0, tpsSum = 0, truncated = 0, failures = 0;
    const misses = [];
    for (const item of cases) {
      try {
        const result = await translate(model, item);
        const score = f1(result.text, item.gold);
        exact += Number(identity(result.text) === identity(item.gold));
        f1Sum += score; msSum += result.ms; tpsSum += result.tokensPerSecond; truncated += Number(result.truncated);
        if (score < 0.8 && misses.length < 5) misses.push({ fonte: item.source, gabarito: item.gold, modelo: result.text });
      } catch (cause) {
        failures += 1;
        if (failures === 1) console.error(`${model}: ${cause.message}`);
      }
    }
    const done = cases.length - failures;
    summary.push({
      modelo: model,
      exata: `${Math.round((exact / cases.length) * 100)}%`,
      f1: (f1Sum / cases.length).toFixed(3),
      "ms/frase": done ? Math.round(msSum / done) : "-",
      "tokens/s": done ? Math.round(tpsSum / done) : "-",
      cortadas: truncated,
      falhas: failures
    });
    if (misses.length) {
      console.log(`Exemplos com F1 < 0,8 em ${model}:`);
      console.table(misses);
    }
  }
  console.table(summary);
})().catch((cause) => {
  console.error(cause);
  process.exitCode = 1;
});
