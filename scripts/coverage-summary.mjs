// Prints the coverage of src/ as a Markdown table, for the summary of a CI run (`$GITHUB_STEP_SUMMARY`).
// Usage: node scripts/coverage-summary.mjs <coverage folder> <title>
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder = 'coverage', title = 'Coverage of src/'] = process.argv.slice(2);
const file = join(folder, 'coverage-summary.json');
if (!existsSync(file)) {
  console.error(`No ${file}: the tests wrote no coverage`);
  process.exit(0);
}
const { total } = JSON.parse(readFileSync(file, 'utf8'));
const row = (name, m) => `| ${name} | ${m.pct}% | ${m.covered} / ${m.total} |`;
console.log([
  `## ${title}`, '',
  '| | Covered | Count |', '|---|---|---|',
  row('Statements', total.statements), row('Branches', total.branches), row('Functions', total.functions), row('Lines', total.lines),
].join('\n'));
