// Stamps the snapshot version into the packages of a checkout, for the snapshot job of release.yml. Nothing is committed back.
//
//   node scripts/snapshot-version.mjs <run number>
//
// The version in the files is the next release, as in the Python data-finder: 0.1.10 (before it is released) has the snapshots 0.1.10-dev.<run> on npm and
// 0.1.10.dev<run> on PyPI. Both sort below 0.1.10, so a release is never replaced by a snapshot, and above the release before it. The release bumps the
// version in the files to the next one at once, so that the snapshots after it are of that.
// query-ui needs the library of the same snapshot, which its peer range (a release range) would not accept.
import { readFileSync, writeFileSync } from 'node:fs';

const run = process.argv[2];
if (!/^[1-9]\d*$/.test(run ?? '')) throw new Error('usage: node scripts/snapshot-version.mjs <run number>');

const root = JSON.parse(readFileSync('package.json', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(root.version)) throw new Error(`package.json has the version ${root.version}, which is not a release version`);
const npmVersion = `${root.version}-dev.${run}`;
const pythonVersion = `${root.version}.dev${run}`;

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
