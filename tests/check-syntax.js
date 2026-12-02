const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
for (const directory of ['.', 'tests', 'scripts']) {
  for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.js'))) {
    const result = spawnSync(process.execPath, ['--check', path.join(directory, file)], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status || 1);
  }
}
console.log('JavaScript syntax: ok');
