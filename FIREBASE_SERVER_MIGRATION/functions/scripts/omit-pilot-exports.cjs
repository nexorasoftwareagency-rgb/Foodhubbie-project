// Firebase discovers the entire entrypoint, even for a filtered --only deploy.
// On a production CI trial release, stage an entrypoint without sandbox-only
// functions so discovery never asks Secret Manager for unconfigured pilot
// credentials. The caller restores the original entrypoint on exit.
const fs = require('node:fs');
const path = process.argv[2];
if (!path) throw Error('Pass the staged Functions index.ts path');
let source = fs.readFileSync(path, 'utf8');
const pilotExports = ['tenantPlanBilling','tenantPlanUsage','onPlanUsageEvidenceCreated','onPlanExhaustionNotice'];
for (const name of pilotExports) {
    const line = new RegExp('^export \\{ '+name+' \\} from [^\\r\\n]+;\\r?$', 'm');
    if (!line.test(source)) throw Error('Pilot export changed: '+name);
    source = source.replace(line, '// '+name+' omitted from the controlled production release.');
}
if (!source.includes("export { supremePlanControl }")) throw Error('Supreme channel control export missing');
fs.writeFileSync(path, source);
console.log('Production discovery manifest excludes sandbox billing and notification exports.');
