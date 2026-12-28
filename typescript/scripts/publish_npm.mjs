#!/usr/bin/env node
/**
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  ansi,
  getPackageGraph,
  maybeRunCommand,
  runCommand as defaultRunCommand,
} from './lib/workspace.mjs';
import {execSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const {yellow, red, green, reset, bold} = ansi;

/** The public npm registry used to detect versions that are already released. */
export const PUBLIC_NPM_REGISTRY = 'https://registry.npmjs.org';

/** How long to wait for the public npm registry before falling back to the staging registry. */
const PUBLIC_NPM_TIMEOUT_MS = 10_000;

/** The GitHub Actions workflow whose success stands in for local tests with --trust-ci. */
export const CI_WORKFLOW_NAME = 'Web and Node.js CI';

/** The file of that workflow, which identifies it to `gh` even if its display name changes. */
const CI_WORKFLOW_FILE = 'web_ci.yml';

/** The repository whose runs count. Without it, `gh` picks a repository from the git remotes. */
const CI_REPO = 'a2ui-project/a2ui';

/**
 * The job that builds and tests every workspace under typescript/, which is what each package's
 * test:ci runs locally. Path filters can skip it in a run that still succeeds.
 */
const CI_TEST_JOB = 'ci-renderers';

/** A pull_request run reports the head commit of the pull request, but tests its merge commit. */
const CI_TRUSTED_EVENTS = new Set(['push', 'schedule', 'workflow_dispatch']);

/**
 * Prints the command line usage instructions and examples.
 */
function printHelp() {
  console.log(`Usage: publish_npm [options]

Publishes A2UI workspace packages to NPM / Artifact Registry in topological dependency order.

Options:
  -p, --package <name>                 Package(s) to publish. Can be specified multiple times.
                                       Accepts short names (e.g., 'web_core') or scoped names (e.g., '@a2ui/web_core').
  --no-dry-run                         Actually publish the packages and obtain fresh auth tokens.
  --trust-ci                           Instead of running tests locally, require a successful
                                       "${CI_WORKFLOW_NAME}" GitHub Actions run in ${CI_REPO} for the
                                       exact commit being published, in which the ${CI_TEST_JOB} job
                                       passed (checked with the GitHub CLI, 'gh'). Runs for pull
                                       requests do not count. Use this when local browser tests cannot
                                       run (for example, when headless Chrome cannot start) and you
                                       publish a commit that CI already tested.
  --skip-tests                         Skip testing packages before publishing without any verification.
                                       Not recommended; prefer --trust-ci. Cannot be combined with it.
  -h, --help                           Show this complete help message.

Examples:
  # Dry run publishing a single package
  ./publish_npm.mjs --package=web_core

  # Actually publish a package from a commit that CI already tested
  ./publish_npm.mjs -p angular --no-dry-run --trust-ci

  # Actually publish multiple packages, skipping tests
  ./publish_npm.mjs -p web_core -p react --no-dry-run --skip-tests`);
}

/**
 * Topologically sorts package objects based on their internal dependencies.
 *
 * @param {Object[]} packageObjects - The package objects to sort.
 * @return {Object[]} The incoming package objects topologically sorted.
 */
function topologicalSort(packageObjects) {
  const sorted = [];
  const visited = new Set();
  const temp = new Set();

  // Create a map from package name to its package object.
  const objectMap = Object.fromEntries(packageObjects.map(p => [p.name, p]));

  function visit(pkg) {
    const name = pkg.name;
    if (temp.has(name)) throw new Error(`Circular dependency detected involving ${name}`);
    if (visited.has(name)) return;

    temp.add(name);
    for (const dep of pkg.internalDependencies) {
      if (dep in objectMap) {
        visit(objectMap[dep]);
      }
    }
    temp.delete(name);
    visited.add(name);
    sorted.push(pkg);
  }

  for (const pkg of packageObjects) {
    visit(pkg);
  }
  return sorted;
}

/**
 * Calculates the difference between two version strings.
 *
 * @param {string | null} oldV - The old version string.
 * @param {string} newV - The new version string.
 * @return {string} The diff type (e.g., 'MAJOR', 'MINOR', 'PATCH', 'SAME', etc.)
 */
function getVersionDiff(oldV, newV) {
  if (oldV == null) return 'NEW';
  if (oldV === newV) return 'SAME';
  const [oCore, ...oPreArr] = oldV.split('-');
  const [nCore, ...nPreArr] = newV.split('-');
  const oPre = oPreArr.join('-');
  const nPre = nPreArr.join('-');

  const [oMaj, oMin, oPat] = oCore.split('.').map(Number);
  const [nMaj, nMin, nPat] = nCore.split('.').map(Number);

  if (nMaj > oMaj) return nPre ? 'PREMAJOR' : 'MAJOR';
  if (nMaj === oMaj && nMin > oMin) return nPre ? 'PREMINOR' : 'MINOR';
  if (nMaj === oMaj && nMin === oMin && nPat > oPat) return nPre ? 'PREPATCH' : 'PATCH';
  if (oCore === nCore) {
    if (oPre && !nPre) return 'GRADUATION (RELEASE)';
    if (!oPre && nPre) return 'OLDER_OR_UNKNOWN';
    return 'PRERELEASE';
  }

  return 'OLDER_OR_UNKNOWN';
}

/**
 * Checks the current Git branch and commit.
 *
 * This method warns the user if there are uncommitted changes.
 * It also prints the current branch and commit hash.
 *
 * @param {Function} exec - The execSync function to use.
 * @return {{commitHash: string|null, isDirty: boolean}} The current commit hash, or null if Git
 *     could not be queried, and whether the working tree has uncommitted changes.
 */
function checkGitProvenance(exec) {
  console.log(`\n${bold}Checking Git provenance${reset}\n`);
  let currentBranch = 'unknown';
  let commitHash = null;
  let isDirty = false;

  try {
    currentBranch = exec('git rev-parse --abbrev-ref HEAD', {encoding: 'utf8'}).trim();
    commitHash = exec('git rev-parse HEAD', {encoding: 'utf8'}).trim();
    const status = exec('git status --porcelain', {encoding: 'utf8'}).trim();
    isDirty = status.length > 0;
  } catch {
    // Should this throw an Error?
    console.warn(
      `${yellow}⚠️ Could not verify Git status. Ensure you are in a valid Git repository.${reset}`,
    );
  }

  if (isDirty) {
    // Should this block the process unless --no-git-check or similar is passed?
    console.warn(
      `${yellow}⚠️  WARNING: Your Git working tree is DIRTY (you have uncommitted changes).${reset}`,
    );
    console.warn(
      '   Publishing from a dirty tree means the published code will NOT exactly match the commit history.',
    );
    console.warn(
      '   It is highly recommended to commit or stash your changes before publishing.\n',
    );
  }

  console.log(`- Publishing from branch: ${currentBranch}`);
  console.log(`- Commit hash: ${commitHash ?? 'unknown'}`);

  return {commitHash, isDirty};
}

/**
 * Runs a `gh` query against {@link CI_REPO} and returns its parsed JSON output.
 *
 * @param {Function} exec - The execSync function to use.
 * @param {string} args - The `gh` arguments, which must request JSON output.
 * @return {*} The parsed output.
 */
function queryGitHub(exec, args) {
  const command = `gh ${args} --repo ${CI_REPO}`;
  let output;
  try {
    // Ignoring stdin keeps `gh` from waiting on a prompt.
    output = exec(command, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
  } catch (e) {
    const detail = e.stderr?.toString().trim();
    throw new Error(
      `${red}❌ Could not query GitHub Actions with \`${command}\`${detail ? `:\n${detail}\n` : '. '}` +
        `Install the GitHub CLI and authenticate it with access to ${CI_REPO} ('gh auth login'), ` +
        `or run the tests locally without --trust-ci.${reset}`,
      {cause: e},
    );
  }
  try {
    return JSON.parse(output);
  } catch (e) {
    throw new Error(`${red}❌ \`${command}\` did not print JSON:\n${output}${reset}`, {cause: e});
  }
}

/**
 * Verifies that CI tested the commit being published.
 *
 * Used by --trust-ci as a substitute for running tests locally. The check is deliberately strict:
 * the working tree must be clean, the commit must be known, and {@link CI_REPO} must have a
 * successful run of the CI workflow for exactly that commit, started by a trusted event, in which
 * {@link CI_TEST_JOB} itself passed.
 *
 * @param {Object} provenance - The result of {@link checkGitProvenance}.
 * @param {Function} exec - The execSync function to use.
 */
function verifyCiPassed({commitHash, isDirty}, exec) {
  console.log(`\n${bold}Verifying "${CI_WORKFLOW_NAME}" on GitHub${reset}\n`);
  if (!commitHash || isDirty) {
    throw new Error(
      `${red}❌ --trust-ci requires a clean working tree at a known commit, so that the CI run ` +
        `matches the code being published.${reset}`,
    );
  }

  const runs = queryGitHub(
    exec,
    `run list --workflow ${CI_WORKFLOW_FILE} --commit ${commitHash} --status success ` +
      '--limit 20 --json databaseId,url,event',
  );
  const verifiedRun = runs
    .filter(run => CI_TRUSTED_EVENTS.has(run.event))
    .find(run =>
      queryGitHub(exec, `run view ${run.databaseId} --json jobs`).jobs.some(
        job => job.name === CI_TEST_JOB && job.conclusion === 'success',
      ),
    );
  if (!verifiedRun) {
    throw new Error(
      `${red}❌ No "${CI_WORKFLOW_NAME}" run in ${CI_REPO} tested commit ${commitHash}: a run ` +
        `counts only if a push, the nightly schedule or a manual dispatch started it and its ` +
        `${CI_TEST_JOB} job passed. Wait for CI to pass on this commit. If this commit is the ` +
        `tip of main and its run skipped ${CI_TEST_JOB}, start a full run with ` +
        `\`gh workflow run ${CI_WORKFLOW_FILE} --repo ${CI_REPO} --ref main\`, wait for it, and ` +
        `retry. Or run the tests locally without --trust-ci.${reset}`,
    );
  }
  console.log(`✅ ${CI_TEST_JOB} passed for ${commitHash}: ${verifiedRun.url}`);
}

/**
 * Adds missing internal workspace dependencies for the given package objects.
 *
 * @param {Object[]} packageObjects - The list of starting package objects.
 * @param {Object} graph - The package graph.
 * @return {Object[]} The list of package objects including all transitively required workspace dependencies.
 */
function ensureWorkspaceDependencies(packageObjects, graph) {
  console.log(`\n${bold}Checking package dependencies${reset}\n`);

  const result = [...packageObjects];
  // A set of the packages we've seen so far (the original packages plus any discovered dependencies)
  const names = new Set(packageObjects.map(p => p.name));
  // The queue of packages whose dependencies we need to check
  const queue = [...packageObjects];
  while (queue.length > 0) {
    const pkg = queue.shift();
    for (const depName of pkg.internalDependencies) {
      if (!names.has(depName)) {
        const depPkg = graph[depName];
        if (depPkg) {
          names.add(depName);
          result.push(depPkg);
          queue.push(depPkg);
          console.warn(
            `${yellow}⚠️  Added:${reset} ${depName} ${yellow}as a required workspace dependency of${reset} ${pkg.name}.`,
          );
        }
      }
    }
  }
  if (result.length === packageObjects.length) {
    console.log('All workspace dependencies are present.');
  }
  return result;
}

/**
 * Gets the versions of a package that the public npm registry already serves.
 *
 * The staging registry that `yarn npm info` queries can lag behind the public registry (for
 * example when staging artifacts are purged between releases). Versions that the public registry
 * already serves must never be rebuilt and re-staged, regardless of what staging reports.
 *
 * Warns when the registry cannot be asked, because the caller then has only the staging registry
 * to go by.
 *
 * @param {Object} pkg - The package to check.
 * @param {Object} options - Options.
 * @param {Function} options.fetchFn - The fetch function to use.
 * @return {Promise<{versions: Set<string>, latest: string|null}|null>} The published versions and
 *     the version that the `latest` tag points to, both empty for a package that is not on the
 *     public registry; or null if the registry could not be asked.
 */
async function getPublicNpmVersions(pkg, {fetchFn}) {
  let failure;
  try {
    const response = await fetchFn(`${PUBLIC_NPM_REGISTRY}/${encodeURIComponent(pkg.name)}`, {
      headers: {Accept: 'application/vnd.npm.install-v1+json'},
      signal: AbortSignal.timeout(PUBLIC_NPM_TIMEOUT_MS),
    });
    if (response.ok) {
      const data = await response.json();
      return {
        versions: new Set(Object.keys(data?.versions ?? {})),
        latest: data?.['dist-tags']?.latest ?? null,
      };
    }
    if (response.status === 404) return {versions: new Set(), latest: null};
    failure = `HTTP ${response.status}`;
  } catch (e) {
    failure = e.message || String(e);
  }
  console.warn(
    `${yellow}⚠️ Could not ask ${PUBLIC_NPM_REGISTRY} about ${pkg.name} (${failure}). ` +
      `Falling back to the staging registry, which can lag behind npm.${reset}`,
  );
  return null;
}

/**
 * Gets the version of a package on the staging registry.
 *
 * @param {Object} pkg - The package to check.
 * @param {Object} options - Options.
 * @param {string|null} options.npmToken - The NPM token to use.
 * @param {Function} options.exec - The execSync function to use.
 * @return {string|null} The version of the package on npm, or null if it does not exist.
 */
function getNpmVersion(pkg, {npmToken, exec}) {
  try {
    const remoteVersionJson = exec(`yarn npm info ${pkg.name} --fields version --json`, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {...process.env, NPM_TOKEN: npmToken},
    }).trim();
    const remoteVersion = JSON.parse(remoteVersionJson)?.version;
    return remoteVersion;
  } catch {
    return null;
  }
}

/**
 * Obtains an Artifact Registry token via gcloud if NPM_TOKEN is not in env.
 *
 * This function throws if the token cannot be retrieved from the gcloud CLI.
 *
 * @param {Function} exec - The execSync function to use.
 * @return {string|null} The token string, or null if it could not be obtained.
 */
function getAccessToken(exec) {
  let npmToken = process.env.NPM_TOKEN;
  if (!npmToken) {
    console.log(`\n${bold}Obtaining Artifact Registry authentication token${reset}\n`);
    try {
      npmToken = exec('gcloud auth print-access-token', {encoding: 'utf8'}).trim();
      console.log(
        `Using token: ${npmToken.substring(0, 5)}...${npmToken.substring(npmToken.length - 5)}`,
      );
    } catch (e) {
      throw new Error(
        `${red}❌ Could not find access token. Run:\n   ${reset}gcloud auth login${red}`,
        {cause: e},
      );
    }
  }
  return npmToken || null;
}

/**
 * Filters the incoming packages list, and returns another one with the packages that should be published.
 *
 * This method skips packages whose local version is already on the public npm registry or on the
 * staging registry, fails if the version on either registry is newer than the local version, and
 * congratulates the user in other cases.
 *
 * @param {Object[]} packages - The package objects to check.
 * @param {Object} options - Option parameters.
 * @param {string|null} options.npmToken - The NPM token to use.
 * @param {Function} options.exec - The execSync function to use.
 * @param {Function} options.fetchFn - The fetch function to use for the public registry.
 * @return {Promise<Object[]>} The packages that still need to be published.
 */
async function filterPublishablePackages(packages, {npmToken, exec, fetchFn}) {
  console.log(`\n${bold}Checking package versions${reset}\n`);

  // The public registry lookups don't depend on each other, so run them at once.
  const publicPackages = await Promise.all(
    packages.map(pkg => getPublicNpmVersions(pkg, {fetchFn})),
  );

  const packagesToPublish = [];
  for (const [i, pkg] of packages.entries()) {
    const localVersion = pkg.version;
    const publicPackage = publicPackages[i];
    if (publicPackage?.versions.has(localVersion)) {
      console.warn(
        `⚠️ ${pkg.name} version ${localVersion} is already published to npm. Skipping (not re-staging).`,
      );
      continue;
    }
    // Publishing a version older than npm's latest would move the `latest` tag back to it.
    if (
      publicPackage?.latest &&
      getVersionDiff(publicPackage.latest, localVersion) === 'OLDER_OR_UNKNOWN'
    ) {
      console.error(
        `❌ ERROR: ${pkg.name} local version (${localVersion}) appears older or invalid compared to the latest version on npm (${publicPackage.latest})!`,
      );
      throw new Error(`Invalid version progression for ${pkg.name}.`);
    }
    const remoteVersion = getNpmVersion(pkg, {npmToken, exec});
    const diff = getVersionDiff(remoteVersion, localVersion);
    switch (diff) {
      case 'NEW':
        console.log(
          `✅ [NEW PACKAGE] ${pkg.name}: Will be published for the first time as ${localVersion}`,
        );
        packagesToPublish.push(pkg);
        break;
      case 'SAME':
        console.warn(
          `⚠️ WARNING: ${pkg.name} version ${localVersion} is already on the staging registry. Skipping.`,
        );
        break;
      case 'OLDER_OR_UNKNOWN':
        console.error(
          `❌ ERROR: ${pkg.name} local version (${localVersion}) appears older or invalid compared to the staging registry version (${remoteVersion})!`,
        );
        throw new Error(`Invalid version progression for ${pkg.name}.`);
      default:
        console.log(`✅ [${diff}] ${pkg.name}: ${remoteVersion} -> ${localVersion}`);
        packagesToPublish.push(pkg);
        break;
    }
  }
  return packagesToPublish;
}

/**
 * Builds and tests all targeted packages.
 *
 * @param {Object[]} packages - The package objects to build and test.
 * @param {boolean} skipTests - Whether to skip tests.
 * @param {Object} options - Options.
 * @param {Function} options.runCommand - The runCommand function to use.
 * @param {string} [options.skipReason] - Why tests are skipped, shown next to the warning.
 */
function buildAndTestPackages(packages, skipTests, {runCommand, skipReason = ''}) {
  for (const pkg of packages) {
    console.log(`\n${bold}Testing ${pkg.name} (${pkg.version})${reset}\n`);
    runCommand('yarn', ['install'], {
      cwd: pkg.dir,
    });

    if (skipTests) {
      console.warn(`${yellow}⚠️  Skipping yarn test for ${pkg.name}${skipReason}${reset}`);
    } else {
      const pkgJson = JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8'));
      const testScript = pkgJson.scripts && pkgJson.scripts['test:ci'] ? 'test:ci' : 'test';
      runCommand('yarn', ['run', testScript], {cwd: pkg.dir});
    }
  }
}

/**
 * Publishes the topologically-sorted packages.
 *
 * @param {Object[]} packages - The package objects to publish.
 * @param {Object} options - Options.
 * @param {string|null} options.npmToken - The NPM token to use.
 * @param {boolean} options.dryRun - Whether to perform a dry run.
 * @param {Function} options.runCommand - The runner command to execute.
 */
function publishPackages(packages, {npmToken, dryRun, runCommand}) {
  for (const pkg of packages) {
    console.log(`\n${bold}Publishing ${pkg.name} (${pkg.version})${reset}\n`);
    maybeRunCommand(
      'yarn',
      ['run', 'publish:package'],
      {
        cwd: pkg.dir,
        env: {...process.env, NPM_TOKEN: npmToken},
      },
      {dryRun, runCommand},
    );
  }
}

export async function main(args, mocks = {}) {
  const runCommand = mocks.runCommand || defaultRunCommand;
  const exec = mocks.execSync || execSync;
  const fetchFn = mocks.fetch || globalThis.fetch;

  const options = {
    package: {
      type: 'string',
      short: 'p',
      multiple: true,
      default: [],
    },
    'dry-run': {
      type: 'boolean',
      default: true,
    },
    'skip-tests': {
      type: 'boolean',
      default: false,
    },
    'trust-ci': {
      type: 'boolean',
      default: false,
    },
    help: {
      type: 'boolean',
      short: 'h',
      default: false,
    },
  };

  const {values} = parseArgs({args, options, allowNegative: true});
  const packagesToPublish = values.package;
  const dryRun = values['dry-run'];
  const skipTests = values['skip-tests'];
  const trustCi = values['trust-ci'];

  if (values.help) {
    printHelp();
    return;
  }

  if (packagesToPublish.length === 0) {
    printHelp();
    throw new Error(
      'Usage: publish_npm --package=pkg1 --package=pkg2 [--no-dry-run] [--trust-ci | --skip-tests]',
    );
  }

  if (trustCi && skipTests) {
    throw new Error(
      '--trust-ci and --skip-tests cannot be combined: --skip-tests would skip the CI ' +
        'verification that --trust-ci asks for. Pass only one of them.',
    );
  }

  const npmToken = getAccessToken(exec);

  // Checks the status of the current git branch.
  const provenance = checkGitProvenance(exec);

  // With --trust-ci, a green CI run on this exact commit stands in for local tests.
  if (trustCi) {
    verifyCiPassed(provenance, exec);
  }

  const graph = getPackageGraph();

  // Resolve short names to full names
  const resolvedPackages = packagesToPublish.map(name => {
    const pkg = Object.values(graph).find(
      p => p.name && (p.name === name || p.name.endsWith('/' + name)),
    );
    if (!pkg) {
      throw new Error(`Package "${name}" not found in workspace.`);
    }
    return pkg;
  });

  // Ensure all workspace dependencies of the resolvedPackages are included.
  const allPackages = ensureWorkspaceDependencies(resolvedPackages, graph);

  // Sort packages topologically (by dependency graph order).
  const packageObjects = topologicalSort(
    await filterPublishablePackages(allPackages, {npmToken, exec, fetchFn}),
  );

  if (packageObjects.length === 0) {
    console.log(
      `${green}Nothing to publish: every requested version is already on npm or on the staging ` +
        `registry.${reset}`,
    );
    return;
  }

  // Ensure packages can be built and tested.
  buildAndTestPackages(packageObjects, skipTests || trustCi, {
    runCommand,
    skipReason: trustCi ? ` (verified by "${CI_WORKFLOW_NAME}" on GitHub)` : '',
  });

  publishPackages(packageObjects, {npmToken, dryRun, runCommand});

  if (!dryRun) {
    console.log(`\nUploaded artifacts to: ${bold}go/a2ui-oss-exit-gate-artifacts${reset}`);
  }
  console.log(`${green}Done.${reset}`);
}

// Only run the script if this file is executed directly.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(err => {
    console.error(`${red}${err.message || err}${reset}`);
    process.exit(1);
  });
}
