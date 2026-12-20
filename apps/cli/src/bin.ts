#!/usr/bin/env node
// Checked before anything else loads, so an older Node gets one clear line instead of a stack trace.
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  process.stderr.write(`ProjectBrain needs Node.js 24 or later; this is Node.js ${process.version}.\n`);
  process.exit(1);
}

const { processIo } = await import('./io.js');
const { main } = await import('./main.js');

process.exitCode = await main(process.argv.slice(2), processIo());
