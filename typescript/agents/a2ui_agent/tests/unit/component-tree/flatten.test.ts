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

import {describe, expect, it} from 'vitest';

import {
  A2uiValidationError,
  ComponentBuilderNode,
  ComponentRef,
  flattenComponentTree,
} from '../../../src/index.js';
import {node} from '../../helpers/component-node.js';

describe('flattenComponentTree', () => {
  it('lists descendants before parents and allocates IDs parent first', () => {
    const tree = node('Column', {
      children: [node('Column', {children: [node('Text', {text: 'a'})]})],
    });

    expect(flattenComponentTree(tree, {rootId: 'panel'})).toEqual([
      {component: 'Text', id: 'panel__text_1', text: 'a'},
      {component: 'Column', id: 'panel__column_1', children: ['panel__text_1']},
      {component: 'Column', id: 'panel', children: ['panel__column_1']},
    ]);
  });

  it('namespaces author IDs under the root and keeps the root ID bare', () => {
    const tree = node('Card', {id: 'card', child: node('Text', {id: 'title', text: 'Hi'})});

    expect(flattenComponentTree(tree)).toEqual([
      {component: 'Text', id: 'card__title', text: 'Hi'},
      {component: 'Card', id: 'card', child: 'card__title'},
    ]);
  });

  it('gives the root the rootId instead of its own ID', () => {
    const tree = node('Card', {id: 'card', child: node('Text')});

    expect(flattenComponentTree(tree, {rootId: 'instance'})).toEqual([
      {component: 'Text', id: 'instance__text_1'},
      {component: 'Card', id: 'instance', child: 'instance__text_1'},
    ]);
  });

  it('allocates the root ID under the "root" prefix when no ID is known', () => {
    expect(flattenComponentTree(node('Card', {child: node('Text')}))).toEqual([
      {component: 'Text', id: 'root__text_1'},
      {component: 'Card', id: 'root__card_1', child: 'root__text_1'},
    ]);
  });

  it('never allocates an ID the author set', () => {
    const tree = node('Row', {
      children: [node('Text', {text: 'allocated'}), node('Text', {id: 'text_1', text: 'authored'})],
    });

    expect(flattenComponentTree(tree, {rootId: 'r'}).map(c => c.id)).toEqual([
      'r__text_2',
      'r__text_1',
      'r',
    ]);
  });

  it('rejects two components that set the same ID', () => {
    const tree = node('Row', {
      children: [node('Text', {id: 'item', text: 'a'}), node('Text', {id: 'item', text: 'b'})],
    });

    expect(() => flattenComponentTree(tree, {rootId: 'r'})).toThrow(A2uiValidationError);
  });

  it('replaces a ComponentRef with its ID and keeps string values as written', () => {
    const tree = node('Column', {
      children: [new ComponentRef('existing'), node('Text', {text: 'new'})],
      label: 'existing',
    });

    expect(flattenComponentTree(tree, {rootId: 'c'})).toEqual([
      {component: 'Text', id: 'c__text_1', text: 'new'},
      {component: 'Column', id: 'c', children: ['existing', 'c__text_1'], label: 'existing'},
    ]);
  });

  it('lists a node that appears twice once and references it from both places', () => {
    const shared = node('Text', {text: 'shared'});
    const tree = node('Row', {children: [shared, shared]});

    expect(flattenComponentTree(tree, {rootId: 'r'})).toEqual([
      {component: 'Text', id: 'r__text_1', text: 'shared'},
      {component: 'Row', id: 'r', children: ['r__text_1', 'r__text_1']},
    ]);
  });

  it('finds nodes inside plain objects and arrays of objects', () => {
    const tree = node('Tabs', {
      tabs: [{title: 'One', child: node('Text', {text: '1'})}],
      list: {path: '/items', componentId: node('Text', {text: {'@path': 'name'}})},
    });

    expect(flattenComponentTree(tree, {rootId: 't'})).toEqual([
      {component: 'Text', id: 't__text_1', text: '1'},
      {component: 'Text', id: 't__text_2', text: {'@path': 'name'}},
      {
        component: 'Tabs',
        id: 't',
        tabs: [{title: 'One', child: 't__text_1'}],
        list: {path: '/items', componentId: 't__text_2'},
      },
    ]);
  });

  it('keeps a plain object with a component property as a value', () => {
    const payload = {component: 'auth-service', id: 'svc', status: 'ok'};
    const tree = node('Button', {
      child: node('Text', {text: 'Inspect'}),
      action: {event: {name: 'inspect', context: {payload}}},
    });

    expect(flattenComponentTree(tree, {rootId: 'btn'})).toEqual([
      {component: 'Text', id: 'btn__text_1', text: 'Inspect'},
      {
        component: 'Button',
        id: 'btn',
        child: 'btn__text_1',
        action: {event: {name: 'inspect', context: {payload}}},
      },
    ]);
  });

  it('leaves out properties set to undefined and keeps null', () => {
    const tree = node('Card', {
      weight: undefined,
      child: node('Text', {text: null, context: {a: undefined, b: 1}}),
    });

    expect(flattenComponentTree(tree, {rootId: 'c'})).toEqual([
      {component: 'Text', id: 'c__text_1', text: null, context: {b: 1}},
      {component: 'Card', id: 'c', child: 'c__text_1'},
    ]);
  });

  it('flattens each root of an array in its own scope', () => {
    const roots = [node('Card', {child: node('Text')}), node('Card', {child: node('Text')})];

    expect(flattenComponentTree(roots, {rootId: 'row'}).map(c => c.id)).toEqual([
      'row_0__text_1',
      'row_0',
      'row_1__text_1',
      'row_1',
    ]);
  });

  it('keeps the ids of an array of roots and numbers the roots without one', () => {
    const roots = [
      node('Card', {child: node('Text')}),
      node('Card', {id: 'details', child: node('Text')}),
      node('Card', {child: node('Text')}),
    ];

    expect(flattenComponentTree(roots).map(c => c.id)).toEqual([
      'root_0__text_1',
      'root_0',
      'details__text_1',
      'details',
      'root_2__text_1',
      'root_2',
    ]);
  });

  it('rejects two roots of an array with the same id', () => {
    const roots = [node('Text', {id: 'title'}), node('Text', {id: 'title'})];

    expect(() => flattenComponentTree(roots)).toThrow(A2uiValidationError);
  });

  it('skips reserved IDs when it allocates', () => {
    const tree = node('Card', {child: node('Text', {text: 'new'})});

    expect(flattenComponentTree(tree, {rootId: 'm1', reservedIds: ['m1__text_1']})).toEqual([
      {component: 'Text', id: 'm1__text_2', text: 'new'},
      {component: 'Card', id: 'm1', child: 'm1__text_2'},
    ]);
  });

  it('skips the IDs that ComponentRefs in the tree refer to', () => {
    const tree = node('Column', {
      children: [new ComponentRef('c__text_1'), node('Text', {text: 'new'})],
    });

    expect(flattenComponentTree(tree, {rootId: 'c'})).toEqual([
      {component: 'Text', id: 'c__text_2', text: 'new'},
      {component: 'Column', id: 'c', children: ['c__text_1', 'c__text_2']},
    ]);
  });

  it('rejects an author ID that becomes a reserved ID', () => {
    const tree = node('Card', {child: node('Text', {id: 'title'})});

    expect(() => flattenComponentTree(tree, {rootId: 'm1', reservedIds: ['m1__title']})).toThrow(
      A2uiValidationError,
    );
  });

  it('numbers the roots of an array past reserved root IDs', () => {
    const roots = [node('Text', {text: 'a'}), node('Text', {text: 'b'})];

    expect(flattenComponentTree(roots, {reservedIds: ['root_0']}).map(c => c.id)).toEqual([
      'root_1',
      'root_2',
    ]);
  });

  it('adds nothing for a root that is a ComponentRef', () => {
    expect(flattenComponentTree(new ComponentRef('existing'))).toEqual([]);
  });

  it('rejects a root that is a plain object', () => {
    const plain = {component: 'Card'} as unknown as ComponentBuilderNode;

    expect(() => flattenComponentTree(plain)).toThrow(A2uiValidationError);
  });

  it('does not change the tree it flattens', () => {
    const child = node('Text', {text: 'a'});
    const tree = node('Card', {child});

    flattenComponentTree(tree, {rootId: 'c'});

    expect(tree['child']).toBe(child);
    expect({...child}).toEqual({component: 'Text', id: undefined, text: 'a'});
  });

  it('terminates on a tree that refers back to an ancestor', () => {
    const card = node('Card');
    card['child'] = node('Column', {children: [card]});

    expect(flattenComponentTree(card, {rootId: 'c'})).toEqual([
      {component: 'Column', id: 'c__column_1', children: ['c']},
      {component: 'Card', id: 'c', child: 'c__column_1'},
    ]);
  });
});

describe('ComponentRef', () => {
  it('is a node with the referenced ID and no component name', () => {
    const ref = new ComponentRef('existing');

    expect(ref).toBeInstanceOf(ComponentBuilderNode);
    expect(ref.id).toBe('existing');
    expect(ref.component).toBe('');
  });
});
