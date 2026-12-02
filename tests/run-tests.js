(async () => {
  require("./shared.test.js");
  require("./feedback.test.js");
  await require("./learning.test.js");
  require("./content-dom.test.js");
  await require("./content-recovery.test.js");
  require("./content-classifier.test.js");
  await require("./background.test.js");
  require("./project-integrity.test.js");
  await require("./ollama-client.test.js");
})().catch((cause) => {
  console.error(cause);
  process.exitCode = 1;
});
