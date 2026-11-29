// Append a ledger entry to PROJECT_LEDGER.md as UTF-8 (no BOM).
//   node tools/append-ledger.cjs <file-with-the-entry.md>
//
// Why this exists: PowerShell's Get-Content/Set-Content round-trip decodes
// UTF-8 as the system ANSI codepage and re-encodes it, which silently
// double-encodes every non-ASCII character in the ledger (₹ -> â‚¹).
// Node reads and writes UTF-8 by default, so the append is byte-safe.
'use strict';
const fs = require('fs');
const path = require('path');

const entryFile = process.argv[2];
if (!entryFile) {
  console.error('usage: node tools/append-ledger.cjs <entry.md>');
  process.exit(2);
}
const ledger = path.join(process.cwd(), 'PROJECT_LEDGER.md');
const entry = fs.readFileSync(path.resolve(entryFile), 'utf8').trimEnd();
const cur = fs.readFileSync(ledger, 'utf8');
fs.writeFileSync(ledger, cur.replace(/\s+$/, '') + '\n\n' + entry + '\n', { encoding: 'utf8' });
console.log('ledger appended:', entry.split('\n')[0].slice(0, 80));
