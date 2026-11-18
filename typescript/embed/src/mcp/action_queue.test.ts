/*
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

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {TaskQueue} from './action_queue.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

describe('TaskQueue', () => {
  it('enforces the concurrency limit across microtask handoffs', async () => {
    const busyStates: boolean[] = [];
    const queue = new TaskQueue(1, busy => busyStates.push(busy));
    const started: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const first = deferred();
    const second = deferred();
    const third = deferred();

    const makeTask = (name: string, gate: Promise<void>) => async () => {
      started.push(name);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await gate;
      } finally {
        inFlight--;
      }
      return name;
    };

    const p1 = queue.run(makeTask('first', first.promise));
    const p2 = queue.run(makeTask('second', second.promise));

    // Schedule `third` in the microtask between `first`'s `finally` calling `next()` and `second`
    // resuming from its `await`.
    let p3!: Promise<string>;
    const scheduledThird = first.promise
      .then(() => undefined)
      .then(() => {
        p3 = queue.run(makeTask('third', third.promise));
      });

    first.resolve();
    await Promise.all([p1, scheduledThird]);

    second.resolve();
    third.resolve();
    const results = await Promise.all([p2, p3]);

    assert.deepEqual(results, ['second', 'third']);
    assert.deepEqual(started, ['first', 'second', 'third']);
    assert.equal(maxInFlight, 1);
    assert.deepEqual(busyStates, [true, false]);
  });

  it('releases the slot and notifies idle when a task rejects', async () => {
    const busyStates: boolean[] = [];
    const queue = new TaskQueue(1, busy => busyStates.push(busy));

    await assert.rejects(
      queue.run(async () => {
        throw new Error('boom');
      }),
      /boom/,
    );
    const result = await queue.run(async () => 'ok');

    assert.equal(result, 'ok');
    assert.deepEqual(busyStates, [true, false, true, false]);
  });
});
