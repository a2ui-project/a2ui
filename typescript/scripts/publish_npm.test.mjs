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
import {getNpmPackageInfo, main} from './publish_npm.mjs';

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
    };

    await main(['--package=web_core', '--skip-tests'], mocks);

    const hasTest = executedCommands.some(cmd => cmd.includes('run test'));
    assert.strictEqual(hasTest, false, 'Should NOT run tests when --skip-tests is passed');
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

  it('should skip yarn npm info calls for private packages', () => {
    let execCalled = false;
    const info = getNpmPackageInfo(
      {name: '@a2ui/private-pkg', private: true},
      {
        npmToken: 'dummy',
        exec: () => {
          execCalled = true;
          return '{}';
        },
      },
    );
    assert.strictEqual(execCalled, false);
    assert.strictEqual(info.version, null);
    assert.ok(info.dependencies instanceof Map);
    assert.ok(info.peerDependencies instanceof Map);
  });

  it('should throw when a skipped SAME-version workspace dependency has an incompatible peerDependency range', async () => {
    const {getPackageGraph} = await import('./lib/workspace.mjs');
    const graph = getPackageGraph();
    const mdVersion = graph['@a2ui/markdown-it'].version;

    const mocks = {
      runCommand: () => {},
      execSync: cmd => {
        if (cmd.includes('gcloud auth')) return 'dummy_token\n';
        if (cmd.includes('npm info @a2ui/markdown-it')) {
          return JSON.stringify({
            version: mdVersion,
            peerDependencies: {'@a2ui/web_core': '^0.14.0'},
          });
        }
        if (cmd.includes('npm info')) return JSON.stringify({version: '0.14.0'});
        return '';
      },
    };

    await assert.rejects(
      () => main(['--package=react', '--skip-tests'], mocks),
      err => {
        assert.match(err.message, /Incompatible dependency version for @a2ui\/markdown-it/);
        return true;
      },
    );
  });

  it('should throw when a skipped SAME-version workspace dependency is missing a local workspace dependency on npm', async () => {
    const {getPackageGraph} = await import('./lib/workspace.mjs');
    const graph = getPackageGraph();
    const mdVersion = graph['@a2ui/markdown-it'].version;

    const mocks = {
      runCommand: () => {},
      execSync: cmd => {
        if (cmd.includes('gcloud auth')) return 'dummy_token\n';
        if (cmd.includes('npm info @a2ui/markdown-it')) {
          return JSON.stringify({
            version: mdVersion,
            peerDependencies: {},
          });
        }
        if (cmd.includes('npm info')) return JSON.stringify({version: '0.14.0'});
        return '';
      },
    };

    await assert.rejects(
      () => main(['--package=react', '--skip-tests'], mocks),
      err => {
        assert.match(
          err.message,
          /Missing published dependency @a2ui\/web_core for @a2ui\/markdown-it/,
        );
        return true;
      },
    );
  });

  it('should allow skipping a SAME-version workspace dependency when its peerDependency range is compatible', async () => {
    const {getPackageGraph} = await import('./lib/workspace.mjs');
    const graph = getPackageGraph();
    const mdVersion = graph['@a2ui/markdown-it'].version;
    const webCoreVersion = graph['@a2ui/web_core'].version;
    const executedCommands = [];

    const mocks = {
      runCommand: (cmd, args, options) => {
        executedCommands.push(
          `${cmd} ${args.join(' ')} (in ${options?.cwd ? options.cwd.split('/').pop() : 'root'})`,
        );
      },
      execSync: cmd => {
        if (cmd.includes('gcloud auth')) return 'dummy_token\n';
        if (cmd.includes('npm info @a2ui/markdown-it')) {
          return JSON.stringify({
            version: mdVersion,
            peerDependencies: {'@a2ui/web_core': `^${webCoreVersion}`},
          });
        }
        if (cmd.includes('npm info @a2ui/web_core')) {
          return JSON.stringify({version: webCoreVersion});
        }
        if (cmd.includes('npm info')) return JSON.stringify({version: '0.0.1'});
        return '';
      },
    };

    await main(['--package=react', '--skip-tests'], mocks);
    const hasReactInstall = executedCommands.some(cmd => cmd.includes('yarn install (in react)'));
    const hasMdInstall = executedCommands.some(cmd =>
      cmd.includes('yarn install (in markdown-it)'),
    );
    assert.ok(hasReactInstall, 'Should still test/prepare react');
    assert.strictEqual(hasMdInstall, false, 'Should skip markdown-it when already compatible');
  });
});
