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

import {describe, it} from 'node:test';
import assert from 'node:assert';
import {main} from './publish_npm.mjs';
import {getPackageGraph} from './lib/workspace.mjs';

/** A fetch mock for a public npm registry that has none of the packages. */
const fetchNotFound = async () => ({ok: false, status: 404, json: async () => ({})});

/**
 * Creates a fetch mock for a public npm registry that serves the given versions.
 *
 * @param {Object<string, string[]>} published - Package name to its published versions.
 */
function fetchWithVersions(published) {
  return async url => {
    const name = decodeURIComponent(url.split('/').pop());
    const versions = published[name];
    if (!versions) return {ok: false, status: 404, json: async () => ({})};
    return {
      ok: true,
      status: 200,
      json: async () => ({versions: Object.fromEntries(versions.map(v => [v, {}]))}),
    };
  };
}

/** Successful `git` and `gcloud` responses for a clean checkout at a fixed commit. */
function gitExec(cmd) {
  if (cmd.includes('rev-parse --abbrev-ref')) return 'main\n';
  if (cmd.includes('rev-parse HEAD')) return 'abc123\n';
  if (cmd.includes('git status')) return '';
  return null;
}

describe('publish_npm script integration test', () => {
  it('should topologically sort packages based on dependencies', async () => {
    const executedCommands = [];
    const mocks = {
      runCommand: (cmd, args, options) => {
        executedCommands.push(
          `${cmd} ${args.join(' ')} (in ${options?.cwd ? options.cwd.split('/').pop() : 'root'})`,
        );
      },
      execSync: cmd => {
        if (cmd.includes('npm info')) return '0.0.1\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await main(
      [
        '--package=lit',
        '--package=web_core',
        '--package=markdown-it',
        '--skip-tests',
        '--no-dry-run',
      ],
      mocks,
    );

    const webCoreInstallIndex = executedCommands.findIndex(
      cmd => cmd.includes('install') && cmd.includes('web_core'),
    );
    const markdownItInstallIndex = executedCommands.findIndex(
      cmd => cmd.includes('install') && cmd.includes('markdown-it'),
    );
    const litInstallIndex = executedCommands.findIndex(
      cmd => cmd.includes('install') && cmd.includes('lit'),
    );

    assert.ok(webCoreInstallIndex < litInstallIndex, 'web_core must be prepared before lit');
    assert.ok(markdownItInstallIndex < litInstallIndex, 'markdown-it must be prepared before lit');
  });

  it('should default to dry-run mode (skip publish)', async () => {
    const executedCommands = [];
    let gcloudCalled = false;
    const mocks = {
      runCommand: (cmd, args) => {
        executedCommands.push(`${cmd} ${args.join(' ')}`);
      },
      execSync: cmd => {
        if (cmd.includes('gcloud auth')) gcloudCalled = true;
        if (cmd.includes('npm info')) return '0.0.1\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await main(['--package=web_core'], mocks);

    const hasPublish = executedCommands.some(cmd => cmd.includes('publish:package'));
    const hasInstall = executedCommands.some(cmd => cmd.includes('yarn install'));

    assert.strictEqual(gcloudCalled, true, 'Should authenticate in dry-run to query yarn npm info');
    assert.strictEqual(hasPublish, false, 'Should NOT publish in dry-run');
    assert.ok(hasInstall, 'Should still run yarn install in dry-run by default');
  });

  it('should authenticate and publish when --no-dry-run is passed', async () => {
    const executedCommands = [];
    let gcloudCalled = false;
    const mocks = {
      runCommand: (cmd, args) => {
        executedCommands.push(`${cmd} ${args.join(' ')}`);
      },
      execSync: cmd => {
        if (cmd.includes('gcloud auth')) gcloudCalled = true;
        if (cmd.includes('npm info')) return '0.0.1\n';
        return 'dummy_token\n';
      },
      fetch: fetchNotFound,
    };

    await main(['--package=web_core', '--no-dry-run'], mocks);

    const hasPublish = executedCommands.some(cmd => cmd.includes('publish:package'));

    assert.ok(gcloudCalled, 'Should authenticate via gcloud when --no-dry-run is passed');
    assert.ok(hasPublish, 'Should publish when --no-dry-run is passed');
  });

  it('should skip tests when --skip-tests is passed', async () => {
    const executedCommands = [];
    const mocks = {
      runCommand: (cmd, args) => {
        executedCommands.push(`${cmd} ${args.join(' ')}`);
      },
      execSync: cmd => {
        if (cmd.includes('npm info')) return '0.0.1\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await main(['--package=web_core', '--skip-tests'], mocks);

    const hasTest = executedCommands.some(cmd => cmd.includes('run test'));
    assert.strictEqual(hasTest, false, 'Should NOT run tests when --skip-tests is passed');
  });

  it('should skip packages whose version is already on the public npm registry', async () => {
    const executedCommands = [];
    const stagingQueries = [];
    const mocks = {
      runCommand: (cmd, args, options) => {
        executedCommands.push(
          `${cmd} ${args.join(' ')} (in ${options?.cwd ? options.cwd.split('/').pop() : 'root'})`,
        );
      },
      execSync: cmd => {
        if (cmd.includes('npm info')) {
          stagingQueries.push(cmd);
          // Staging lags far behind npm for every package.
          return '{"version":"0.0.1"}\n';
        }
        return '';
      },
      // The public registry already serves the workspace versions of lit's dependencies.
      fetch: fetchWithVersions(
        Object.fromEntries(
          Object.values(getPackageGraph())
            .filter(p => p.name && p.name !== '@a2ui/lit')
            .map(p => [p.name, [p.version]]),
        ),
      ),
    };

    await main(['--package=lit', '--skip-tests', '--no-dry-run'], mocks);

    const published = executedCommands.filter(cmd => cmd.includes('publish:package'));
    assert.deepStrictEqual(
      published,
      ['yarn run publish:package (in lit)'],
      'Only lit should be published; its dependencies are already on npm',
    );
    assert.ok(
      stagingQueries.every(cmd => cmd.includes('@a2ui/lit')),
      'Dependencies already on npm should not be looked up on the staging registry',
    );
  });

  it('should fall back to the staging registry when the public registry is unreachable', async () => {
    const executedCommands = [];
    const mocks = {
      runCommand: (cmd, args) => {
        executedCommands.push(`${cmd} ${args.join(' ')}`);
      },
      execSync: cmd => {
        if (cmd.includes('npm info')) return '{"version":"0.0.1"}\n';
        return '';
      },
      fetch: async () => {
        throw new Error('network down');
      },
    };

    await main(['--package=web_core', '--skip-tests', '--no-dry-run'], mocks);

    const hasPublish = executedCommands.some(cmd => cmd.includes('publish:package'));
    assert.ok(hasPublish, 'Should still publish based on the staging registry version');
  });

  it('should skip local tests with --trust-ci when CI passed on the commit', async () => {
    const executedCommands = [];
    let ghQuery = null;
    const mocks = {
      runCommand: (cmd, args) => {
        executedCommands.push(`${cmd} ${args.join(' ')}`);
      },
      execSync: cmd => {
        const git = gitExec(cmd);
        if (git !== null) return git;
        if (cmd.includes('gh run list')) {
          ghQuery = cmd;
          return '[{"databaseId":1,"url":"https://example.test/run/1","conclusion":"success"}]';
        }
        if (cmd.includes('npm info')) return '{"version":"0.0.1"}\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await main(['--package=web_core', '--trust-ci', '--no-dry-run'], mocks);

    assert.ok(ghQuery, 'Should query GitHub Actions runs');
    assert.match(ghQuery, /--commit abc123/, 'Should query the exact commit being published');
    assert.match(ghQuery, /--status success/, 'Should only accept successful runs');
    assert.strictEqual(
      executedCommands.some(cmd => cmd.includes('run test')),
      false,
      'Should NOT run tests when CI passed',
    );
    assert.ok(
      executedCommands.some(cmd => cmd.includes('publish:package')),
      'Should publish after CI verification',
    );
  });

  it('should refuse --trust-ci when no successful CI run exists for the commit', async () => {
    const executedCommands = [];
    const mocks = {
      runCommand: (cmd, args) => {
        executedCommands.push(`${cmd} ${args.join(' ')}`);
      },
      execSync: cmd => {
        const git = gitExec(cmd);
        if (git !== null) return git;
        if (cmd.includes('gh run list')) return '[]';
        if (cmd.includes('npm info')) return '{"version":"0.0.1"}\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await assert.rejects(
      () => main(['--package=web_core', '--trust-ci', '--no-dry-run'], mocks),
      err => {
        assert.match(err.message, /No successful "Web and Node.js CI" run found for commit abc123/);
        return true;
      },
    );
    assert.strictEqual(executedCommands.length, 0, 'Should not install, test, or publish');
  });

  it('should refuse --trust-ci on a dirty working tree', async () => {
    const mocks = {
      runCommand: () => {},
      execSync: cmd => {
        if (cmd.includes('git status')) return ' M typescript/core/web_core/src/index.ts\n';
        const git = gitExec(cmd);
        if (git !== null) return git;
        if (cmd.includes('gh run list')) return '[{"conclusion":"success"}]';
        if (cmd.includes('npm info')) return '{"version":"0.0.1"}\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await assert.rejects(
      () => main(['--package=web_core', '--trust-ci'], mocks),
      err => {
        assert.match(err.message, /requires a clean working tree/);
        return true;
      },
    );
  });

  it('should automatically add core dependencies if missing', async () => {
    const executedCommands = [];
    const mocks = {
      runCommand: (cmd, args, options) => {
        executedCommands.push(
          `${cmd} ${args.join(' ')} (in ${options?.cwd ? options.cwd.split('/').pop() : 'root'})`,
        );
      },
      execSync: cmd => {
        if (cmd.includes('npm info')) return '{"version":"0.0.1"}\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await main(['--package=lit'], mocks);

    const hasLitInstall = executedCommands.some(cmd => cmd.includes('yarn install (in lit)'));
    const hasCoreInstall = executedCommands.some(cmd => cmd.includes('yarn install (in web_core)'));
    const hasMdInstall = executedCommands.some(cmd =>
      cmd.includes('yarn install (in markdown-it)'),
    );

    assert.ok(hasLitInstall, 'Should run yarn install in lit');
    assert.ok(hasCoreInstall, 'Should run yarn install in web_core');
    assert.ok(hasMdInstall, 'Should run yarn install in markdown-it');
  });

  it('should include @a2ui/sandbox and @a2ui/web_core before @a2ui/catalog-mcp', async () => {
    const executedCommands = [];
    const mocks = {
      runCommand: (cmd, args, options) => {
        executedCommands.push(
          `${cmd} ${args.join(' ')} (in ${options?.cwd ? options.cwd.split('/').pop() : 'root'})`,
        );
      },
      execSync: cmd => {
        if (cmd.includes('npm info')) return '{"version":"0.0.1"}\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await main(['--package=catalog-mcp', '--skip-tests', '--no-dry-run'], mocks);

    const webCorePublishIndex = executedCommands.findIndex(
      cmd => cmd.includes('publish:package') && cmd.includes('(in web_core)'),
    );
    const sandboxPublishIndex = executedCommands.findIndex(
      cmd => cmd.includes('publish:package') && cmd.includes('(in sandbox)'),
    );
    const mcpPublishIndex = executedCommands.findIndex(
      cmd => cmd.includes('publish:package') && cmd.includes('(in mcp)'),
    );

    assert.ok(webCorePublishIndex >= 0, 'Should publish web_core');
    assert.ok(sandboxPublishIndex >= 0, 'Should publish sandbox');
    assert.ok(mcpPublishIndex >= 0, 'Should publish catalog-mcp');
    assert.ok(webCorePublishIndex < sandboxPublishIndex, 'web_core must publish before sandbox');
    assert.ok(sandboxPublishIndex < mcpPublishIndex, 'sandbox must publish before catalog-mcp');
  });

  it('should include @a2ui/web_core before @a2ui/catalog-foundation', async () => {
    const executedCommands = [];
    const mocks = {
      runCommand: (cmd, args, options) => {
        executedCommands.push(
          `${cmd} ${args.join(' ')} (in ${options?.cwd ? options.cwd.split('/').pop() : 'root'})`,
        );
      },
      execSync: cmd => {
        if (cmd.includes('npm info')) return '{"version":"0.0.1"}\n';
        return '';
      },
      fetch: fetchNotFound,
    };

    await main(['--package=catalog-foundation', '--skip-tests', '--no-dry-run'], mocks);

    const webCorePublishIndex = executedCommands.findIndex(
      cmd => cmd.includes('publish:package') && cmd.includes('(in web_core)'),
    );
    const foundationPublishIndex = executedCommands.findIndex(
      cmd => cmd.includes('publish:package') && cmd.includes('(in foundation)'),
    );

    assert.ok(webCorePublishIndex >= 0, 'Should publish web_core');
    assert.ok(foundationPublishIndex >= 0, 'Should publish catalog-foundation');
    assert.ok(
      webCorePublishIndex < foundationPublishIndex,
      'web_core must publish before catalog-foundation',
    );
  });

  it('should throw an error when no packages are specified', async () => {
    await assert.rejects(
      () => main([]),
      err => {
        assert.match(err.message, /Usage: publish_npm --package=pkg1/);
        return true;
      },
    );
  });

  it('should output help message and return early when --help is passed', async () => {
    const executedCommands = [];
    const mocks = {
      runCommand: (cmd, args) => {
        executedCommands.push(`${cmd} ${args.join(' ')}`);
      },
      execSync: () => '',
    };

    await main(['--help'], mocks);
    assert.strictEqual(
      executedCommands.length,
      0,
      'Should not run any commands when help is passed',
    );
  });

  it('should throw when the auth token cannot be obtained', async () => {
    const originalNpmToken = process.env.NPM_TOKEN;
    delete process.env.NPM_TOKEN;

    const mocks = {
      runCommand: () => {},
      execSync: cmd => {
        if (cmd.includes('gcloud auth')) {
          throw new Error('gcloud command failed');
        }
        return '';
      },
    };

    try {
      await assert.rejects(
        () => main(['--package=web_core'], mocks),
        err => {
          assert.match(err.message, /Could not find access token/);
          return true;
        },
      );
    } finally {
      if (originalNpmToken !== undefined) {
        process.env.NPM_TOKEN = originalNpmToken;
      }
    }
  });
});
