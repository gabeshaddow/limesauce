'use strict';
// Weekly Studio IQ Coach report: asks the local 27B (through the same coach the
// app uses, numbered sources from our index and the vault), writes the report to
// the vault and prints a short version for Discord #projects. Never posts on its own;
// the Hermes cron delivers stdout. Usage: node studio-iq-coach-weekly.cjs [--dry-run]
const fs = require('node:fs');
const path = require('node:path');
const { openDb, defaultDbPath } = require('./studio-iq-db.cjs');
const { createServer } = require('./studio-iq-server.cjs');

const QUESTION = 'Weekly review. 1) How did my channel do this week (views per hour, best and weakest videos)? 2) What did my competitors and the niche outliers do that worked? 3) Which 3 videos should I make next, with titles, and when should I post them? 4) One thing to fix on my existing videos. Keep it under 300 words.';

function reportMarkdown({ answer, sources, model, at }) {
  const day = at.slice(0, 10);
  return [
    '---', `date: ${day}`, 'type: studio-iq-coach', 'tags: [youtube, studio-iq]', '---', '',
    `# Studio IQ Coach, week of ${day}`, '', answer, '', '## Sources', ...sources.map(s => `- [${s.n}] ${s.title}${s.cited ? ' (cited)' : ''}`), '',
    `Made by the local ${model} from the Studio IQ index (studio-iq.db) and vault notes. No paid services.`, '',
  ].join('\n');
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const vault = require('./vault-config.cjs').VAULT;
  const db = openDb(defaultDbPath());
  const s = createServer({ db, vault });
  const r = await s.coach({ question: QUESTION });
  const md = reportMarkdown(r);
  const rel = path.join(require('./vault-layout.cjs').names().studioIq, `Coach ${r.at.slice(0, 10)}.md`);
  if (!dry) require('./vault-guard.cjs').createVaultGuard({ vaultRoot: vault }).writeFileSync(rel, md, { actor: 'agent' });
  const short = r.answer.length > 1500 ? r.answer.slice(0, 1500).replace(/\s+\S*$/, '') + ' ...' : r.answer;
  console.log(`Studio IQ Coach, week of ${r.at.slice(0, 10)}${dry ? ' (dry run)' : ''}\n${short}\nFull report: vault ${rel.replace(/\\/g, '/')}`);
  db.close();
}

if (require.main === module) main().catch(e => { console.log('Studio IQ Coach failed: ' + (e && e.message || e)); process.exit(1); });
module.exports = { reportMarkdown, QUESTION };
