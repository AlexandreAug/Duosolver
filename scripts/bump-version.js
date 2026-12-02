const fs = require("node:fs");
const path = require("node:path");

const version = process.argv[2] || "";
const note = process.argv.slice(3).join(" ").trim() || "Atualização de manutenção.";
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("Uso: npm run version:bump -- MAJOR.MINOR.PATCH [nota do changelog]");
  process.exit(1);
}

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const write = (file, value) => fs.writeFileSync(path.join(root, file), value, "utf8");

const manifest = JSON.parse(read("manifest.json"));
manifest.version = version;
write("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);

const packageJson = JSON.parse(read("package.json"));
packageJson.version = version;
write("package.json", `${JSON.stringify(packageJson, null, 2)}\n`);

const shared = read("shared.js");
if (!/const VERSION = "\d+\.\d+\.\d+";/.test(shared)) throw new Error("VERSION não encontrada em shared.js");
write("shared.js", shared.replace(/const VERSION = "\d+\.\d+\.\d+";/, `const VERSION = "${version}";`));

const readme = read("README.md");
write("README.md", readme.replace(/^## O que a versão \d+\.\d+\.\d+ faz$/m, `## O que a versão ${version} faz`));

const changelog = read("CHANGELOG.md");
if (new RegExp(`^## ${version.replace(/\./g, "\\.")}$`, "m").test(changelog)) {
  throw new Error(`A versão ${version} já existe no CHANGELOG.md`);
}
write("CHANGELOG.md", changelog.replace(/^# Changelog\s*/m, `# Changelog\n\n## ${version}\n\n- ${note}\n\n`));

console.log(`Versão atualizada para ${version} em manifest.json, package.json, shared.js, README.md e CHANGELOG.md.`);
