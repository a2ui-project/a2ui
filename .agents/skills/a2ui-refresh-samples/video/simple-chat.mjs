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

import {CONTROLS, LANDING, PERSONA, choose} from './simple-chat-persona.mjs';

/**
 * Takes a simple chat sample app, under samples/simple_chat, through its main
 * flow.
 *
 * Jane sends the default prompt and answers the assistant's questions as
 * simple-chat-persona.mjs describes: she presses the option the assistant
 * offers when it offers one, except for one answer she types to show that
 * typing still works, and types her answers when it offers none. On one
 * answer she pauses, adds context and resumes. The run ends on the
 * recommendation, after the messages given with `--then <message>`, if any,
 * and scrolls up through it and back.
 *
 * Needs the chat's buttons: Send, Pause, Resume, and "Send and resume".
 * Takes a screenshot after each answer.
 *
 * @param {import('../../record-app-video/tools/record.mjs').Context} ctx
 */
export default async function simpleChat({
  page,
  args,
  note,
  beat,
  shot,
  button,
  press,
  type,
  scroll,
}) {
  // A '--then' with no value after it, or followed by another flag, adds
  // nothing.
  const then = args.flatMap((a, i) =>
    a === '--then' && i + 1 < args.length && !args[i + 1].startsWith('--') ? [args[i + 1]] : [],
  );

  /** The names of the buttons on screen, without the app's own. */
  async function options() {
    const names = await page
      .locator('button, [role="button"]')
      .evaluateAll(els =>
        els.map(e => (e.getAttribute('aria-label') || e.textContent || '').trim()),
      );
    return names.filter(n => n && !CONTROLS.test(n));
  }

  /**
   * Waits for the answer to finish, and resumes it if it failed.
   *
   * Gemini returns 503 under load often enough to spoil a recording, and a
   * failed answer is paused, so Resume tries it again.
   */
  async function waitForAnswer() {
    for (let attempt = 1; ; attempt++) {
      await button('Pause').waitFor({timeout: 30000});
      await button('Pause').waitFor({state: 'detached', timeout: 180000});
      await beat(1000);
      if ((await button('Resume').count()) === 0 || attempt === 3) break;
      note('the answer failed, resuming');
      await press('Resume');
    }
    await beat(2500);
    await shot();
  }

  async function send(text) {
    await type(text);
    await press('Send');
  }

  await button('Send').waitFor({timeout: 30000});
  await beat(2500);

  note('sends the default prompt');
  // Options are told apart by position, not by label, so a later turn can
  // offer "Yes" again. Only the ones after those already seen are new.
  let seenCount = (await options()).length;
  await press('Send');
  await waitForAnswer();

  const used = new Set();
  // Whether Jane pressed any option, and whether she typed the answer that
  // shows typing next to them.
  let pressedAny = false;
  let typedNextToOptions = false;
  for (let turn = 0; turn < 8; turn++) {
    const all = await options();
    // When the app removes the options of earlier turns, all of them are new.
    const offered = all.length >= seenCount ? all.slice(seenCount) : all;
    seenCount = all.length;
    if (offered.some(o => LANDING.test(o))) {
      note(`the assistant recommends, offering ${JSON.stringify(offered)}`);
      break;
    }

    let rule;
    if (offered.length > 0) {
      const choice = choose(offered, used);
      rule = choice.rule;
      if (rule?.typed) {
        note(
          `types "${rule.reply}" (${rule.name}), instead of pressing one of ${JSON.stringify(offered)}`,
        );
        await send(rule.reply);
        typedNextToOptions = true;
      } else {
        const label = offered[Math.max(choice.index, 0)];
        note(
          `presses "${label}" of ${JSON.stringify(offered)}${rule ? ` (${rule.name})` : ', matching no rule'}`,
        );
        await press(label);
        pressedAny = true;
      }
    } else {
      rule = PERSONA.find(r => !used.has(r) && r.reply);
      // With nothing offered and nothing left to say, the last answer was the
      // recommendation.
      if (!rule) break;
      note(`types "${rule.reply}" (${rule.name})`);
      await send(rule.reply);
    }
    if (rule) used.add(rule);

    if (rule?.pause) {
      await button('Pause').waitFor({timeout: 30000});
      await beat(2500);
      if ((await button('Pause').count()) === 0) {
        // The answer finished before the pause: the context goes as a message.
        note(`warning: the answer finished too fast to pause; sends "${rule.pause}"`);
        await send(rule.pause);
      } else {
        note('pauses the answer');
        await press('Pause');
        await beat(2000);
        note(`adds "${rule.pause}" and resumes`);
        await type(rule.pause);
        await press('Send and resume');
      }
    }
    await waitForAnswer();
  }

  if (pressedAny && !typedNextToOptions) {
    note('warning: no answer was typed, so the video does not show typing next to the options');
  }

  for (const message of then) {
    note(`types "${message}"`);
    await send(message);
    await waitForAnswer();
  }

  // The last answer can be taller than the screen: scroll up through it and
  // back down.
  await scroll(-12);
  await beat(1500);
  await scroll(12);
  await beat(3000);
}
