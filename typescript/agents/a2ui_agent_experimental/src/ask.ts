/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Ergonomic direct-caller helpers for the `@a2ui/agent-experimental` decision kernel.
 */

import {A2uiValidationError} from '@a2ui/agent';

import {
  type ConversationTurn,
  type DecisionAnswer,
  DecisionBatch,
  type DecisionModel,
  DecisionQuestion,
  type InputPart,
  QuestionKind,
  validateQuestionFields,
} from './models.js';
import {invokeDecisionModel} from './runtime.js';

export class QuestionSpec {
  readonly kind: QuestionKind;
  readonly prompt: string;
  readonly options: readonly string[];
  readonly optionTexts: readonly string[];
  readonly context: Readonly<Record<string, unknown>>;
  readonly allowNone: boolean;

  constructor(init: {
    kind: QuestionKind;
    prompt: string;
    options?: readonly string[];
    optionTexts?: readonly string[];
    context?: Readonly<Record<string, unknown>>;
    allowNone?: boolean;
  }) {
    if (typeof init.prompt !== 'string' || !init.prompt.trim()) {
      throw new A2uiValidationError('QuestionSpec.prompt must be a non-empty string.');
    }
    const options = Object.freeze([...(init.options ?? [])]);
    const optionTexts = Object.freeze([...(init.optionTexts ?? [])]);
    const allowNone = init.allowNone ?? true;
    validateQuestionFields({
      label: 'QuestionSpec',
      kind: init.kind,
      options,
      optionTexts,
      allowNone,
    });
    this.kind = init.kind;
    this.prompt = init.prompt;
    this.options = options;
    this.optionTexts = optionTexts;
    this.context = Object.freeze({...init.context});
    this.allowNone = allowNone;
    Object.freeze(this);
  }

  toQuestion(questionId: string): DecisionQuestion {
    return new DecisionQuestion({
      id: questionId,
      kind: this.kind,
      prompt: this.prompt,
      options: this.options,
      optionTexts: this.optionTexts,
      context: this.context,
      allowNone: this.allowNone,
    });
  }
}

export function yesNo(
  prompt: string,
  options: {yesText?: string; noText?: string; context?: Readonly<Record<string, unknown>>} = {},
): QuestionSpec {
  const ctx: Record<string, unknown> = {...options.context};
  if (options.yesText !== undefined) ctx.yes = options.yesText;
  if (options.noText !== undefined) ctx.no = options.noText;
  return new QuestionSpec({
    kind: QuestionKind.BOOLEAN,
    prompt,
    context: ctx,
    allowNone: false,
  });
}

export function choice(
  prompt: string,
  options: readonly string[],
  init: {
    optionTexts?: readonly string[];
    allowNone?: boolean;
    context?: Readonly<Record<string, unknown>>;
  } = {},
): QuestionSpec {
  return new QuestionSpec({
    kind: QuestionKind.CHOICE,
    prompt,
    options,
    optionTexts: init.optionTexts,
    allowNone: init.allowNone ?? true,
    context: init.context,
  });
}

export function score(
  prompt: string,
  levels: readonly string[],
  init: {
    optionTexts?: readonly string[];
    context?: Readonly<Record<string, unknown>>;
  } = {},
): QuestionSpec {
  return new QuestionSpec({
    kind: QuestionKind.SCORE,
    prompt,
    options: levels,
    optionTexts: init.optionTexts,
    allowNone: false,
    context: init.context,
  });
}

export class DecisionAnswers {
  private readonly _answers: ReadonlyMap<string, DecisionAnswer>;

  constructor(answers: Readonly<Record<string, DecisionAnswer>>) {
    this._answers = new Map(Object.entries(answers));
    Object.freeze(this);
  }

  get(name: string): DecisionAnswer | undefined {
    return this._answers.get(name);
  }

  require(name: string): DecisionAnswer {
    const ans = this._answers.get(name);
    if (!ans) {
      throw new A2uiValidationError(`Unknown decision answer '${name}'.`);
    }
    return ans;
  }

  has(name: string): boolean {
    return this._answers.has(name);
  }

  keys(): IterableIterator<string> {
    return this._answers.keys();
  }

  entries(): IterableIterator<[string, DecisionAnswer]> {
    return this._answers.entries();
  }

  get size(): number {
    return this._answers.size;
  }

  toRecord(): Readonly<Record<string, DecisionAnswer>> {
    return Object.fromEntries(this._answers.entries());
  }
}

export interface AskOptions {
  readonly state?: string | null;
  readonly sharedContext?: Readonly<Record<string, unknown>>;
  readonly instructions?: string | null;
  readonly conversation?: readonly ConversationTurn[];
  readonly inputParts?: readonly InputPart[];
  readonly timeoutSeconds?: number | null;
}

/**
 * Asks one or more named decision questions in a single model call.
 */
export async function ask(
  model: DecisionModel,
  questions: Readonly<Record<string, QuestionSpec>>,
  options: AskOptions = {},
): Promise<DecisionAnswers> {
  const entries = Object.entries(questions);
  if (entries.length === 0) {
    throw new A2uiValidationError('ask() requires at least one question.');
  }
  const builtQuestions = entries.map(([name, spec]) => {
    if (!(spec instanceof QuestionSpec)) {
      throw new A2uiValidationError(`Question '${name}' must be a QuestionSpec.`);
    }
    return spec.toQuestion(name);
  });
  const batch = new DecisionBatch({
    sharedContext: options.sharedContext,
    questions: builtQuestions,
    state: options.state ?? null,
    instructions: options.instructions ?? null,
    conversation: options.conversation,
    inputParts: options.inputParts,
  });
  const answers = await invokeDecisionModel(model, batch, {
    timeoutSeconds: options.timeoutSeconds,
  });
  const byId: Record<string, DecisionAnswer> = {};
  for (const ans of answers) {
    byId[ans.questionId] = ans;
  }
  return new DecisionAnswers(byId);
}
