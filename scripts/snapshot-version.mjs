// Stamps the snapshot version into the packages of a checkout, for the snapshot job of release.yml. Nothing is committed back.
//
//   node scripts/snapshot-version.mjs <run number>
//
// The version is the next patch after the released one, as a prerelease of it: 0.1.9 is followed by 0.1.10-dev.<run> on npm and 0.1.10.dev<run> on
// PyPI. Both sort below 0.1.10, so a release is never replaced by a snapshot, and above 0.1.9, so a snapshot is newer than the last release.
// query-ui needs the library of the same snapshot, which its peer range (a release range) would not accept.
import { readFileSync, writeFileSync } from 'node:fs';

const run = process.argv[2];
if (!/^[1-9]\d*$/.test(run ?? '')) throw new Error('usage: node scripts/snapshot-version.mjs <run number>');

const root = JSON.parse(readFileSync('package.json', 'utf8'));
const [major, minor, patch] = root.version.split('.').map(Number);
const next = `${major}.${minor}.${patch + 1}`;
const npmVersion = `${next}-dev.${run}`;
const pythonVersion = `${next}.dev${run}`;

for (const path of ['package.json', 'query-ui/package.json', 'er-diagram/package.json']) {
  const json = JSON.parse(readFileSync(path, 'utf8'));
  json.version = npmVersion;
  if (json.peerDependencies?.['data-finder-ts'] !== undefined) json.peerDependencies['data-finder-ts'] = npmVersion;
  writeFileSync(path, JSON.stringify(json, null, 2) + '\n');
}

const pyproject = readFileSync('pyproject.toml', 'utf8');
const stamped = pyproject.replace(/^version = ".*"$/m, `version = "${pythonVersion}"`);
if (stamped === pyproject) throw new Error('pyproject.toml has no version to stamp');
writeFileSync('pyproject.toml', stamped);

console.log(`npm ${npmVersion}, PyPI ${pythonVersion}`);
