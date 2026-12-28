// Add the outlet website Rules branch to an authorized export of LIVE rules.
// No Firebase client, no credentials, no networking, no deployment.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const key = 'outletSitePublications';

function prepare(live, candidate) {
  if (!live?.rules || !candidate?.rules?.[key] || typeof live.rules !== 'object') {
    throw Error('Expected two Firebase Rules JSON documents');
  }
  if (Object.hasOwn(live.rules, key)) {
    assert.deepEqual(live.rules[key], candidate.rules[key],
      'The live publication rule differs; manual review required before replacing it');
    return structuredClone(live);
  }
  const merged = structuredClone(live);
  merged.rules[key] = structuredClone(candidate.rules[key]);
  const check = structuredClone(merged);
  delete check.rules[key];
  assert.deepEqual(check, live, 'A non-publication rule changed');
  return merged;
}

module.exports = { prepare };
if (require.main === module) {
  const [liveExport, output] = process.argv.slice(2);
  if (!liveExport || !output || path.resolve(liveExport) === path.resolve(output)) {
    console.error('Usage: node tools/prepare-outlet-site-rules.cjs <authorized-live-export.json> <new-output.json>');
    process.exit(2);
  }
  try {
    const get = p => JSON.parse(fs.readFileSync(p,'utf8'));
    const live = get(liveExport);
    const candidate = get(path.join(__dirname,'..','database.rules.json'));
    fs.writeFileSync(output,JSON.stringify(prepare(live,candidate),null,2)+'\n',{encoding:'utf8',flag:'wx'});
    console.log(Object.hasOwn(live.rules,key) ? 'No Rules branch changed.' : 'Only rules.outletSitePublications added.');
  } catch (e) {
    console.error('Rules overlay was not written:',e.message);
    process.exit(1);
  }
}
