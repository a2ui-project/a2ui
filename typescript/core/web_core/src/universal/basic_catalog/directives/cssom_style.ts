/*
 * Copyright 2026 Google LLC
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

import {noChange} from 'lit';
import {
  Directive,
  directive,
  type DirectiveParameters,
  type ElementPart,
  type PartInfo,
  PartType,
} from 'lit/directive.js';

/** Inline style properties by CSS name (`flex`, `align-items`); an absent value removes one. */
export type CssomStyleProperties = Readonly<Record<string, string | number | null | undefined>>;

/**
 * Sets inline style properties through the CSSOM (`element.style.setProperty`), never through
 * the `style` attribute.
 *
 * A Content Security Policy without `'unsafe-inline'` in `style-src` blocks a `style`
 * attribute, Lit's `styleMap` included, whose first render is committed as the attribute.
 * Properties set through the CSSOM are allowed.
 */
class CssomStyleDirective extends Directive {
  private previous = new Set<string>();

  constructor(partInfo: PartInfo) {
    super(partInfo);
    if (partInfo.type !== PartType.ELEMENT) {
      throw new Error('cssomStyle must be used in an element binding: <span ${cssomStyle(...)}>');
    }
  }

  render(_properties: CssomStyleProperties) {
    return noChange;
  }

  override update(part: ElementPart, [properties]: DirectiveParameters<this>) {
    const {style} = part.element as HTMLElement;
    const current = new Set<string>();
    for (const [name, value] of Object.entries(properties)) {
      if (value === null || value === undefined) continue;
      style.setProperty(name, String(value));
      current.add(name);
    }
    for (const name of this.previous) {
      if (!current.has(name)) style.removeProperty(name);
    }
    this.previous = current;
    return noChange;
  }
}

/** Binds inline style properties to an element through the CSSOM: `<span ${cssomStyle({flex: 2})}>`. */
export const cssomStyle = directive(CssomStyleDirective);
