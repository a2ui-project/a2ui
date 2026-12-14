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
export default async function simpleChat(ctx) {
  const {args, note, beat, button, press, scroll} = ctx;

  await button('Send').waitFor({timeout: 30000});
  await beat(2500);

  note('sends the default prompt');
  // Options are told apart by position, not by label, so a later turn can
  // offer "Yes" again. Only the ones after those already seen are new.
  let seenCount = (await options(ctx)).length;
  await press('Send');
  await waitForAnswer(ctx);

  const used = new Set();
  // Whether Jane pressed any option, and whether she typed the answer that
  // shows typing next to them.
  const shown = {pressed: false, typed: false};
  for (let turn = 0; turn < 8; turn++) {
    const all = await options(ctx);
    const offered = newOptions(all, seenCount);
    seenCount = all.length;
    if (offered.some(o => LANDING.test(o))) {
      note(`the assistant recommends, offering ${JSON.stringify(offered)}`);
      break;
    }

    const rule =
      offered.length > 0
        ? await answerWithOptions(ctx, offered, used, shown)
        : await answerByTyping(ctx, used);
    // With nothing offered and nothing left to say, the last answer was the
    // recommendation.
    if (!rule && offered.length === 0) break;
    if (rule?.pause) await pauseAndAdd(ctx, rule.pause);
    await waitForAnswer(ctx);
  }

  if (shown.pressed && !shown.typed) {
    note('warning: no answer was typed, so the video does not show typing next to the options');
  }

  for (const message of thenMessages(args)) {
    note(`types "${message}"`);
    await send(ctx, message);
    await waitForAnswer(ctx);
  }

  // The last answer can be taller than the screen: scroll up through it and
  // back down.
  await scroll(-12);
  await beat(1500);
  await scroll(12);
  await beat(3000);
}

/**
 * The messages given with `--then <message>`. A '--then' with no value after
 * it, or followed by another flag, adds nothing.
 *
 * @param {string[]} args
 */
function thenMessages(args) {
  return args.flatMap((a, i) =>
    a === '--then' && i + 1 < args.length && !args[i + 1].startsWith('--') ? [args[i + 1]] : [],
  );
}

/**
 * The options a turn offers: those after the ones already seen. When the app
 * removes the options of earlier turns, all of them are new.
 *
 * @param {string[]} all The options on screen.
 * @param {number} seenCount How many options were on screen before.
 */
function newOptions(all, seenCount) {
  return all.length >= seenCount ? all.slice(seenCount) : all;
}

/**
 * The names of the buttons on screen, without the app's own.
 *
 * @param {import('../../record-app-video/tools/record.mjs').Context} ctx
 */
async function options({page}) {
  const names = await page
    .locator('button, [role="button"]')
    .evaluateAll(els => els.map(e => (e.getAttribute('aria-label') || e.textContent || '').trim()));
  return names.filter(n => n && !CONTROLS.test(n));
}

/**
 * Waits for the answer to finish, and resumes it if it failed.
 *
 * Gemini returns 503 under load often enough to spoil a recording, and a
 * failed answer is paused, so Resume tries it again.
 *
 * @param {import('../../record-app-video/tools/record.mjs').Context} ctx
 */
async function waitForAnswer({note, beat, shot, button, press}) {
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

/**
 * Types a message and sends it.
 *
 * @param {import('../../record-app-video/tools/record.mjs').Context} ctx
 * @param {string} text
 */
async function send({type, press}, text) {
  await type(text);
  await press('Send');
}

/**
 * Answers a turn that offers options: presses the one the persona picks, or
 * types its reply when the rule says to type.
 *
 * @param {import('../../record-app-video/tools/record.mjs').Context} ctx
 * @param {string[]} offered The options of this turn.
 * @param {Set<object>} used The persona rules already used; gets the one
 *     that matched.
 * @param {{pressed: boolean, typed: boolean}} shown Set to true for what
 *     this answer shows: a pressed option, or typing next to the options.
 * @returns the persona rule that matched, if any.
 */
async function answerWithOptions(ctx, offered, used, shown) {
  const {rule, index} = choose(offered, used);
  if (rule) used.add(rule);
  if (rule?.typed) {
    ctx.note(
      `types "${rule.reply}" (${rule.name}), instead of pressing one of ${JSON.stringify(offered)}`,
    );
    await send(ctx, rule.reply);
    shown.typed = true;
  } else {
    const label = offered[Math.max(index, 0)];
    ctx.note(
      `presses "${label}" of ${JSON.stringify(offered)}${rule ? ` (${rule.name})` : ', matching no rule'}`,
    );
    await ctx.press(label);
    shown.pressed = true;
  }
  return rule;
}

/**
 * Answers a turn that offers no options by typing the next unused reply.
 *
 * @param {import('../../record-app-video/tools/record.mjs').Context} ctx
 * @param {Set<object>} used The persona rules already used; gets the one
 *     typed.
 * @returns the persona rule used, or undefined when none is left.
 */
async function answerByTyping(ctx, used) {
  const rule = PERSONA.find(r => !used.has(r) && r.reply);
  if (rule) {
    used.add(rule);
    ctx.note(`types "${rule.reply}" (${rule.name})`);
    await send(ctx, rule.reply);
  }
  return rule;
}

/**
 * Pauses the answer, adds context and resumes it. When the answer finishes
 * before it can be paused, sends the context as a message instead.
 *
 * @param {import('../../record-app-video/tools/record.mjs').Context} ctx
 * @param {string} context
 */
async function pauseAndAdd(ctx, context) {
  const {note, beat, button, press, type} = ctx;
  await button('Pause').waitFor({timeout: 30000});
  await beat(2500);
  if ((await button('Pause').count()) === 0) {
    note(`warning: the answer finished too fast to pause; sends "${context}"`);
    await send(ctx, context);
    return;
  }
  note('pauses the answer');
  await press('Pause');
  await beat(2000);
  note(`adds "${context}" and resumes`);
  await type(context);
  await press('Send and resume');
}
