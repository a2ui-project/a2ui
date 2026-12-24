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

import * as fs from 'fs';
import * as path from 'path';
import {fileURLToPath} from 'url';
import {describe, it, expect, vi} from 'vitest';
import {AgentToRendererMessage} from '../../../../src/internal/web-core.js';
import {loadBasicCatalog} from '../../../helpers/basic-catalogs.js';
import {
  catalogFromTestDocument,
  loadConformanceCatalog,
  readConformanceCatalog,
} from '../../../helpers/conformance-catalogs.js';
import {compileSurfaces, surface, text} from '../../../helpers/express.js';
import {A2uiCatalogError} from '../../../../src/errors.js';
import {ExpressPromptGenerator} from '../../../../src/inference-formats/express/prompt-generator.js';
import {CatalogSchemaHelper} from '../../../../src/inference-formats/express/schema-helper.js';

const basicCatalogV10 = loadBasicCatalog('1.0');
const basicCatalogV09 = loadBasicCatalog('v0.9');
const basicCatalogV091 = loadBasicCatalog('v0.9.1');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('ExpressPromptGenerator', () => {
  describe('1. Golden files byte-for-byte check', () => {
    it('generateBaseRules() for the v1.0 basic catalog matches express_base_rules.txt BYTE FOR BYTE', () => {
      const goldenPath = path.resolve(
        __dirname,
        '../../../../../../../conformance/test_data/skills/express_base_rules.txt',
      );
      const expected = fs.readFileSync(goldenPath, 'utf8');

      const generator = new ExpressPromptGenerator([basicCatalogV10]);
      expect(generator.generateBaseRules()).toBe(expected);
    });

    it("names a component of the active catalogs in rule 15's root example", () => {
      // The basic catalog's first container with a single child reference is `Card`.
      expect(new ExpressPromptGenerator([basicCatalogV10]).generateBaseRules()).toContain(
        'root = Card(...)',
      );

      // A catalog without such a container falls back to its first component, so a pruned
      // catalog never shows a component the model can't use.
      const textOnly = basicCatalogV10.withEntries([basicCatalogV10.components.get('Text')!], []);
      const rules = new ExpressPromptGenerator([textOnly]).generateBaseRules();
      expect(rules).toContain('root = Text(...)');
      expect(rules).not.toContain('Card(');
    });

    it('teaches Event userMessage= in rule 8 for v1.0+ catalogs and omits it for v0.9 and v0.9.1', () => {
      const v10Rules = new ExpressPromptGenerator([basicCatalogV10]).generateBaseRules();
      expect(v10Rules).toContain('`Event(name, context?, userMessage=...)`');
      expect(v10Rules).toContain('Event("reply", userMessage="Replying now")');
      expect(v10Rules).toContain(
        'Event("save_deal", {rep: $/form/rep}, userMessage=$/form/summary)',
      );

      for (const preV10Catalog of [basicCatalogV09, basicCatalogV091]) {
        const preRules = new ExpressPromptGenerator([preV10Catalog]).generateBaseRules();
        expect(preRules).toContain(
          '8. Action events: represent server-side actions using the Event helper:\n   Event("save_deal", {rep: $/form/rep})',
        );
        expect(preRules).not.toContain('userMessage=');
      }
    });

    it('generateCatalogInstructions() for the v1.0 basic catalog matches express_catalog_instructions.txt BYTE FOR BYTE', () => {
      const goldenPath = path.resolve(
        __dirname,
        '../../../../../../../conformance/test_data/skills/express_catalog_instructions.txt',
      );
      const expected = fs.readFileSync(goldenPath, 'utf8');

      const cat = basicCatalogV10;
      const generator = new ExpressPromptGenerator([cat]);
      const actual = generator.generateCatalogInstructions(cat);

      expect(actual).toBe(expected);
    });
  });

  describe('2. Catalog instructions for the conformance and v0.9 basic catalogs', () => {
    it('generates expected instructions for simplified catalog v1.0', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const actual = generator.generateCatalogInstructions(cat);

      const expected =
        '## Positional Component Signatures\n\n' +
        'Use these exact positional signatures to instantiate components. Do not output property keys:\n' +
        '• Button(child (static), action (static))\n' +
        '  - Description: A control that emits an action when pressed.\n' +
        '• Card(child (static))\n' +
        '  - Description: A container holding a single child.\n' +
        '• Column(children)\n' +
        '  - Description: A layout that stacks its children vertically.\n' +
        '• Text(text, variant? (static))\n' +
        '  - Description: Displays a run of text.\n' +
        "  - variant: Must be one of: 'body', 'caption'\n\n" +
        '## Positional Function Signatures\n\n' +
        'Use these exact positional signatures to instantiate check rules or logic functions:\n' +
        '• formatString(value)\n' +
        '  - Description: Interpolates data model values into a template string.\n' +
        '• openUrl(url)\n' +
        "  - Description: Opens a URL in the renderer's browser or handler.\n" +
        '• required(value)\n' +
        '  - Description: Checks that the value is not null, undefined or empty.';

      expect(actual).toBe(expected);
    });

    it('generates expected instructions for forms catalog v1.0', () => {
      const cat = loadConformanceCatalog('forms_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const actual = generator.generateCatalogInstructions(cat);

      const expected =
        '## Positional Component Signatures\n\n' +
        'Use these exact positional signatures to instantiate components. Do not output property keys:\n' +
        '• TextField(label, value?, placeholder?, checks? (static))\n' +
        "  - Description: A single line text input. It composes the protocol's Checkable mixin, so its validation checks travel in `@checks`.\n\n" +
        '## Positional Function Signatures\n\n' +
        'Use these exact positional signatures to instantiate check rules or logic functions:\n' +
        '• regex(value, pattern)\n' +
        '  - Description: Checks the value against a regular expression.\n' +
        '• required(value)\n' +
        '  - Description: Checks that the value is not null, undefined or empty.';

      expect(actual).toBe(expected);
    });

    it('generates expected instructions for custom catalog v1.0', () => {
      const cat = loadConformanceCatalog('custom_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const actual = generator.generateCatalogInstructions(cat);

      const expected =
        '## Positional Component Signatures\n\n' +
        'Use these exact positional signatures to instantiate components. Do not output property keys:\n' +
        '• Chart(values (static), caption?)\n' +
        '  - Description: Plots a series of numbers.\n' +
        '• Gauge(value (static))\n' +
        '  - Description: Shows a single value on a scale.\n\n' +
        '## Positional Function Signatures\n\n' +
        'Use these exact positional signatures to instantiate check rules or logic functions:\n' +
        '• percent(value)\n' +
        '  - Description: Renders a ratio as a percentage string.';

      expect(actual).toBe(expected);
    });

    it('generates expected instructions for basic catalog v0.9', () => {
      const cat = basicCatalogV09;
      const generator = new ExpressPromptGenerator([cat]);
      const actual = generator.generateCatalogInstructions(cat);

      expect(actual).toContain('• AudioPlayer(url, description?, weight? (static))');
      expect(actual).toContain(
        '• Button(child (component ID), variant? (static), action (static), weight? (static), checks? (static))',
      );
      expect(actual).toContain(
        '• TextField(label, value?, variant? (static), validationRegexp? (static), weight? (static), checks? (static))',
      );
    });
  });

  describe('3. Substring expectations from conformance prompt_generator.yaml', () => {
    it('test_express_snippet_names_every_function_of_the_catalog', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const snippet = generator.generate();

      expect(snippet).toContain('formatString');
      expect(snippet).toContain('openUrl');
    });

    it('test_express_snippet_omits_a_pruned_component', () => {
      // Create a simplified catalog schema pruned to Text
      const schema = readConformanceCatalog('simplified_catalog_v1_0.json');
      const prunedSchema = {
        ...schema,
        components: {
          Text: schema.components.Text,
        },
      };
      const cat = catalogFromTestDocument(prunedSchema);
      const generator = new ExpressPromptGenerator([cat]);
      const snippet = generator.generate();

      expect(snippet).toContain('Text(');
      expect(snippet).not.toContain('Button(');
      expect(snippet).not.toContain('Card(');
      expect(snippet).not.toContain('Column(');
    });

    it('test_express_snippet_omits_a_pruned_function', () => {
      // Create a simplified catalog schema pruned to formatString function
      const schema = readConformanceCatalog('simplified_catalog_v1_0.json');
      const prunedSchema = {
        ...schema,
        functions: {
          formatString: schema.functions.formatString,
        },
      };
      const cat = catalogFromTestDocument(prunedSchema);
      const generator = new ExpressPromptGenerator([cat]);
      const instructions = generator.generateCatalogInstructions();

      expect(instructions).toContain('formatString');
      expect(instructions).not.toContain('openUrl');
    });

    it('test_express_snippet_names_both_catalogs_and_their_ids', () => {
      const cat1 = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const cat2 = loadConformanceCatalog('custom_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat1, cat2]);
      const snippet = generator.generate();

      expect(snippet).toContain('conformance/simplified');
      expect(snippet).toContain('conformance/custom');
      expect(snippet).toContain('Text(');
      expect(snippet).toContain('Column(');
      expect(snippet).toContain('Chart(');
      expect(snippet).toContain('Gauge(');
      expect(snippet).toContain('openUrl');
      expect(snippet).toContain('percent');
    });

    it('test_express_snippet_renders_supplied_examples', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const examples: Record<string, AgentToRendererMessage[]> = {
        [cat.id]: [
          {
            version: '1.0',
            createSurface: {
              surfaceId: 's1',
              catalogId: 'conformance/simplified',
            },
          },
          {
            version: '1.0',
            updateComponents: {
              surfaceId: 's1',
              components: [
                {
                  id: 'root',
                  component: 'Text',
                  text: 'Hello',
                },
              ],
            },
          },
        ] as AgentToRendererMessage[],
      };
      const generator = new ExpressPromptGenerator([cat], examples);
      const snippet = generator.generate();

      expect(snippet).toContain('surface("s1")');
      expect(snippet).toContain('root = Text("Hello")');
    });

    it('test_express_snippet_without_examples_carries_no_example', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const snippet = generator.generate();

      expect(snippet).toContain('Text(');
      expect(snippet).not.toContain('surface("s1")');
      expect(snippet).not.toContain('root = Text("Hello")');
    });

    it('test_express_snippet_names_its_sentinel_tag', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const snippet = generator.generate();

      expect(snippet).toContain('<a2ui>');
      expect(snippet).toContain('</a2ui>');
      expect(snippet).not.toContain('<a2ui-json>');
    });

    it('test_express_snippet_describes_positional_signatures', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const snippet = generator.generate();

      expect(snippet).toContain('Text(');
      expect(snippet).toContain('Button(');
      expect(snippet).toContain('Card(');
      expect(snippet).toContain('Column(');
    });

    it('test_express_snippet_describes_only_the_allowed_envelopes', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat], undefined, [
        'createSurface',
        'updateComponents',
      ]);
      const snippet = generator.generate();

      expect(snippet).toContain('surface(');
      expect(snippet).not.toContain('deleteSurface(');
    });

    it('test_express_snippet_describes_every_envelope_without_an_allowlist', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const snippet = generator.generate();

      expect(snippet).toContain('surface(');
      expect(snippet).toContain('deleteSurface(');
      expect(snippet).toContain('$/');
    });

    it('test_express_snippet_is_deterministic', () => {
      const cat1 = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const cat2 = loadConformanceCatalog('custom_catalog_v1_0.json');
      const examples: Record<string, AgentToRendererMessage[]> = {
        [cat1.id]: [
          {
            version: '1.0',
            createSurface: {
              surfaceId: 's1',
              catalogId: 'conformance/simplified',
            },
          },
          {
            version: '1.0',
            updateComponents: {
              surfaceId: 's1',
              components: [
                {
                  id: 'root',
                  component: 'Text',
                  text: 'Hello',
                },
              ],
            },
          },
        ] as AgentToRendererMessage[],
      };
      const gen1 = new ExpressPromptGenerator([cat1, cat2], examples);
      const gen2 = new ExpressPromptGenerator([cat1, cat2], examples);

      const snippet1 = gen1.generate();
      const snippet2 = gen2.generate();

      expect(snippet1).toBe(snippet2);
      expect(snippet1).toContain('Text(');
      expect(snippet1).toContain('Chart(');
    });

    it('test_express_no_active_catalogs_is_an_error', () => {
      expect(() => new ExpressPromptGenerator([])).toThrow(A2uiCatalogError);
    });

    it('stamps no catalogId on a system function call in an updateComponents example', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const components = [
        {id: 'root', component: 'Column', children: {path: '/items', componentId: 'row'}},
        {id: 'row', component: 'Text', text: {'@call': '@index'}},
      ];
      const examples = {
        [cat.id]: [{version: '1.0', updateComponents: {surfaceId: 's1', components}}],
      } as Record<string, AgentToRendererMessage[]>;
      const snippet = new ExpressPromptGenerator([cat], examples).generate();
      expect(snippet).toContain('Text(@index())');

      const rawMarkdown =
        '```json\n' +
        JSON.stringify([{version: '1.0', updateComponents: {surfaceId: 's1', components}}]) +
        '\n```';
      const transformed = new ExpressPromptGenerator([cat]).transformExamples(rawMarkdown, cat);
      expect(transformed).not.toContain('```json');
      expect(transformed).toContain('Text(@index())');
    });

    it('B5: translates fenced json blocks containing updateComponents', () => {
      const cat = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([cat]);
      const rawMarkdown =
        'Here is an example:\n' +
        '```json\n' +
        '[\n' +
        '  {\n' +
        '    "version": "v0.9",\n' +
        '    "updateComponents": {\n' +
        '      "surfaceId": "s1",\n' +
        '      "components": [\n' +
        '        {\n' +
        '          "id": "root",\n' +
        '          "component": "Text",\n' +
        '          "text": "Hello"\n' +
        '        }\n' +
        '      ]\n' +
        '    }\n' +
        '  }\n' +
        ']\n' +
        '```\n' +
        'Done.';

      const transformed = generator.transformExamples(rawMarkdown, cat);
      expect(transformed).not.toContain('```json');
      expect(transformed).toContain('<a2ui>');
      expect(transformed).toContain('surface("s1", update=true)');
      expect(transformed).toContain('root = Text("Hello")');
      expect(transformed).toContain('</a2ui>');
    });

    it('translates fenced v0.9 examples in catalog instructions', () => {
      const doc = JSON.parse(
        fs.readFileSync(
          path.join(__dirname, '../../../../../../../catalogs/basic/v0_9/catalog.json'),
          'utf8',
        ),
      );
      const example = [surface('s1', basicCatalogV09.id), text('s1', 'Hello')];
      doc.instructions = 'Example:\n```json\n' + JSON.stringify(example) + '\n```';
      const cat = catalogFromTestDocument(doc);

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).not.toContain('```json');
      const surfaces = compileSurfaces(instructions, cat);
      expect(surfaces).toHaveLength(1);
      expect(surfaces[0].id).toBe('s1');
      expect(surfaces[0].components).toEqual([{id: 'root', component: 'Text', text: 'Hello'}]);
    });

    it('groups a multi-message fenced example by surface', () => {
      const cat = basicCatalogV09;
      const generator = new ExpressPromptGenerator([cat]);
      // Two surfaces over interleaved messages; updates arrive in the reverse order.
      const example = [
        surface('s1', cat.id),
        surface('s2', cat.id),
        text('s2', 'World'),
        text('s1', 'Hello'),
      ];
      const rawMarkdown = 'Example:\n```json\n' + JSON.stringify(example, null, 2) + '\n```';

      const transformed = generator.transformExamples(rawMarkdown, cat);
      expect(transformed).not.toContain('```json');
      const surfaces = compileSurfaces(transformed, cat);
      expect(surfaces).toHaveLength(2);
      expect(surfaces[0].id).toBe('s1');
      expect(surfaces[0].components).toEqual([{id: 'root', component: 'Text', text: 'Hello'}]);
      expect(surfaces[1].id).toBe('s2');
      expect(surfaces[1].components).toEqual([{id: 'root', component: 'Text', text: 'World'}]);
    });
  });

  it('prompt lists both catalogs', () => {
    const c1 = loadConformanceCatalog('simplified_catalog_v1_0.json');
    const c2 = loadConformanceCatalog('custom_catalog_v1_0.json');
    const generator = new ExpressPromptGenerator([c1, c2]);
    const instructions = generator.generateCatalogInstructions();
    expect(instructions).toContain(`# Catalog: ${c1.id}`);
    expect(instructions).toContain(`# Catalog: ${c2.id}`);
  });

  describe('4. Multi-catalog validation, rules, and examples', () => {
    it('rejects duplicate catalog IDs with A2uiCatalogError', () => {
      const c1 = loadConformanceCatalog('simplified_catalog_v1_0.json');
      expect(() => new ExpressPromptGenerator([c1, c1])).toThrow(A2uiCatalogError);
    });

    it('rejects multiple v0.9 catalogs with A2uiCatalogError', () => {
      const schema1 = JSON.parse(
        fs.readFileSync(
          path.join(__dirname, '../../../../../../../catalogs/basic/v0_9/catalog.json'),
          'utf8',
        ),
      );
      const schema2 = {...schema1, catalogId: 'custom/v09-second'};
      const c1 = catalogFromTestDocument(schema1);
      const c2 = catalogFromTestDocument(schema2);
      expect(() => new ExpressPromptGenerator([c1, c2])).toThrow(A2uiCatalogError);
    });

    it('generates Multiple Catalogs rules when 2 disjoint v1.0 catalogs are active', () => {
      const c1 = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const c2 = loadConformanceCatalog('custom_catalog_v1_0.json');
      const generator = new ExpressPromptGenerator([c1, c2]);
      const rules = generator.generateBaseRules();

      expect(rules).toContain('## Multiple Catalogs');
      expect(rules).toContain(
        'Several component catalogs are active. Each is identified by its catalog ID, and the signatures below are grouped by catalog:',
      );
      expect(rules).toContain(`- \`${c1.id}\``);
      expect(rules).toContain(`- \`${c2.id}\``);
      expect(rules).toContain(
        '16. A surface has no catalog of its own: do not name a catalog on a `surface` line.',
      );
      expect(rules).toContain(`    widget = ComponentName(..., catalogId="${c2.id}")`);
      expect(rules).toContain(`    action = functionName(..., catalogId="${c2.id}")`);
      expect(rules).toContain(`    ?checkName(..., {catalogId: "${c2.id}"})`);
      expect(rules).not.toContain('These names are defined in several catalogs');
    });

    it('generates Multiple Catalogs rules with sorted shared names when overlapping v1.0 catalogs are active', () => {
      const c1 = catalogFromTestDocument({
        catalogId: 'cat/one',
        protocolVersion: '1.0',
        components: {
          Zebra: {
            type: 'object',
            properties: {component: {const: 'Zebra'}},
            required: ['component'],
          },
          Alpha: {
            type: 'object',
            properties: {component: {const: 'Alpha'}},
            required: ['component'],
          },
        },
        functions: {
          zFunc: {
            type: 'object',
            properties: {call: {const: 'zFunc'}, returnType: {const: 'boolean'}},
          },
          aFunc: {
            type: 'object',
            properties: {call: {const: 'aFunc'}, returnType: {const: 'boolean'}},
          },
        },
      });
      const c2 = catalogFromTestDocument({
        catalogId: 'cat/two',
        protocolVersion: '1.0',
        components: {
          Zebra: {
            type: 'object',
            properties: {component: {const: 'Zebra'}},
            required: ['component'],
          },
          Alpha: {
            type: 'object',
            properties: {component: {const: 'Alpha'}},
            required: ['component'],
          },
        },
        functions: {
          zFunc: {
            type: 'object',
            properties: {call: {const: 'zFunc'}, returnType: {const: 'boolean'}},
          },
          aFunc: {
            type: 'object',
            properties: {call: {const: 'aFunc'}, returnType: {const: 'boolean'}},
          },
        },
      });
      const generator = new ExpressPromptGenerator([c1, c2]);
      const rules = generator.generateBaseRules();

      expect(rules).toContain('## Multiple Catalogs');
      expect(rules).toContain(
        [
          'These names are defined in several catalogs and need a `catalogId`:',
          '- Component `Alpha`: `cat/one`, `cat/two`',
          '- Component `Zebra`: `cat/one`, `cat/two`',
          '- Function `aFunc`: `cat/one`, `cat/two`',
          '- Function `zFunc`: `cat/one`, `cat/two`',
        ].join('\n'),
      );
    });

    it('renders multi-catalog and multi-turn examples across active catalogs', () => {
      const c1 = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const c2 = loadConformanceCatalog('custom_catalog_v1_0.json');
      const turn1: AgentToRendererMessage[] = [
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: 'conformance/simplified',
          },
        } as AgentToRendererMessage,
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's1',
            components: [{id: 'root', component: 'Text', text: 'Hello'}],
          },
        } as AgentToRendererMessage,
      ];
      const turn2: AgentToRendererMessage[] = [
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: 'conformance/custom',
          },
        } as AgentToRendererMessage,
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 's1',
            components: [{id: 'root', component: 'Chart', values: [1, 2, 3]}],
          },
        } as AgentToRendererMessage,
      ];
      const generator = new ExpressPromptGenerator([c1, c2], {
        [c1.id]: [turn1, turn2],
      });
      const snippet = generator.generate();

      expect(snippet).toContain('surface("s1")');
      expect(snippet).toContain('root = Text("Hello")');
      expect(snippet).toContain('root = Chart([1, 2, 3])');
    });

    it('decompiles catalog instructions, keyed examples, and markdown examples with the catalog as default when 2+ catalogs are active', () => {
      const c1Doc = {
        catalogId: 'conformance/cat_one',
        protocolVersion: '1.0',
        instructions:
          'Instruction example:\n```json\n' +
          JSON.stringify([
            {version: '1.0', createSurface: {surfaceId: 'inst_s'}},
            {
              version: '1.0',
              updateComponents: {
                surfaceId: 'inst_s',
                components: [{id: 'root', component: 'Label', text: 'FromInstructions'}],
              },
            },
          ]) +
          '\n```',
        components: {
          Label: {
            type: 'object',
            properties: {
              component: {const: 'Label'},
              text: {type: 'string'},
            },
            required: ['component', 'text'],
          },
        },
        functions: {},
      };
      const c1 = catalogFromTestDocument(c1Doc);
      const c2 = loadConformanceCatalog('custom_catalog_v1_0.json');

      const keyedMessages = [
        {version: '1.0', createSurface: {surfaceId: 'keyed_s'}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'keyed_s',
            components: [{id: 'root', component: 'Label', text: 'FromKeyedExample'}],
          },
        },
      ] as unknown as AgentToRendererMessage[];

      const markdownExample =
        'Markdown example:\n```json\n' +
        JSON.stringify([
          {
            version: '1.0',
            updateComponents: {
              surfaceId: 'md_s',
              components: [{id: 'root', component: 'Chart', values: [4, 5]}],
            },
          },
        ]) +
        '\n```';

      const generator = new ExpressPromptGenerator([c1, c2], {
        [c1.id]: keyedMessages,
        [c2.id]: markdownExample,
      });
      const snippet = generator.generate();

      expect(snippet).not.toContain('```json');
      expect(snippet).toContain('root = Label("FromInstructions")');
      expect(snippet).toContain('root = Label("FromKeyedExample")');
      expect(snippet).toContain('root = Chart([4, 5])');
    });

    it('emits the standalone call rule listing only agent-callable functions in v1.0', () => {
      const simplified = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const agentFns = loadConformanceCatalog('agent_functions_catalog_v1_0.json');
      const rules = new ExpressPromptGenerator([simplified, agentFns]).generateBaseRules();
      expect(rules).toContain(
        'Only these functions can be called this way: `notify`, `record`, `peek`.',
      );
      expect(rules).not.toContain('`formatString`');
      expect(rules).not.toContain('`openUrl`');
      expect(rules).not.toContain('`required`');

      const withoutCall = new ExpressPromptGenerator([simplified, agentFns], undefined, [
        'createSurface',
        'updateComponents',
      ]).generateBaseRules();
      expect(withoutCall).not.toContain('Only these functions can be called this way');
    });

    it('accepts PascalCase message names in allowedMessages', () => {
      const simplified = loadConformanceCatalog('simplified_catalog_v1_0.json');
      const rulesFor = (allowedMessages?: string[]) =>
        new ExpressPromptGenerator([simplified], undefined, allowedMessages).generateBaseRules();
      const equivalents: Array<[string[], string[]]> = [
        [['createSurface'], ['CreateSurfaceMessage']],
        [['updateComponents'], ['UpdateComponentsMessage']],
        [['updateDataModel'], ['UpdateDataModelMessage']],
        [
          ['createSurface', 'updateComponents'],
          ['CreateSurfaceMessage', 'UpdateComponentsMessage'],
        ],
      ];
      for (const [camel, pascal] of equivalents) {
        expect(rulesFor(pascal)).toBe(rulesFor(camel));
      }
      // The filtered rules differ from the unfiltered ones, so the equalities
      // above do not hold only because the names were ignored.
      expect(rulesFor(['CreateSurfaceMessage'])).not.toBe(rulesFor());
    });

    it('numbers multi-catalog rules sequentially alongside standalone function call rules and allowedMessages', () => {
      const cat1 = loadConformanceCatalog('agent_functions_catalog_v1_0.json');
      const cat2 = loadConformanceCatalog('custom_catalog_v1_0.json');
      const rules = new ExpressPromptGenerator([cat1, cat2]).generateBaseRules();
      const numbers = [...rules.matchAll(/^(\d+)\. /gm)].map(m => Number(m[1]));
      expect(numbers).toEqual(Array.from({length: numbers.length}, (_, i) => i + 1));
      expect(rules).toContain('## Multiple Catalogs');
      expect(rules).toContain(
        'Only these functions can be called this way: `notify`, `record`, `peek`.',
      );

      const filtered = new ExpressPromptGenerator([cat1, cat2], undefined, [
        'createSurface',
        'updateComponents',
      ]).generateBaseRules();
      const filteredNumbers = [...filtered.matchAll(/^(\d+)\. /gm)].map(m => Number(m[1]));
      expect(filteredNumbers).toEqual(
        Array.from({length: filteredNumbers.length}, (_, i) => i + 1),
      );
      expect(filtered).toContain('## Multiple Catalogs');
      expect(filtered).not.toContain('Only these functions can be called this way');
      expect(filtered).not.toContain('deleteSurface(');
    });

    it('stamps @catalogId on defaultless v1.0 example components with a custom catalogId property without polluting updateDataModel', () => {
      const cat1 = catalogFromTestDocument({
        catalogId: 'https://example.com/cat1.json',
        protocolVersion: '1.0',
        components: {
          CatalogBadge: {
            type: 'object',
            properties: {
              component: {const: 'CatalogBadge'},
              catalogId: {type: 'string'},
            },
            required: ['component', 'catalogId'],
          },
        },
      });
      const cat2 = loadConformanceCatalog('custom_catalog_v1_0.json');
      const examples: Record<string, AgentToRendererMessage[]> = {
        [cat1.id]: [
          {
            version: '1.0',
            updateComponents: {
              surfaceId: 's_no_create',
              components: [
                {
                  id: 'root',
                  component: 'CatalogBadge',
                  catalogId: 'custom-prop-val',
                },
              ],
            },
          },
          {
            version: '1.0',
            updateDataModel: {
              surfaceId: 's_no_create',
              path: '/info',
              value: {component: 'NotAComponent'},
            },
          },
        ] as unknown as AgentToRendererMessage[],
      };
      const snippet = new ExpressPromptGenerator([cat1, cat2], examples).generate();
      expect(snippet).toContain('root = CatalogBadge("custom-prop-val")');
      expect(snippet).toContain('$/info = {component: "NotAComponent"}');
      expect(snippet).not.toContain('@catalogId');
    });

    it('introspects oneOf and anyOf unions for object and array-of-objects property details', () => {
      const cat = catalogFromTestDocument({
        catalogId: 'https://example.com/charts.json',
        protocolVersion: '1.0',
        components: {
          LineChart: {
            type: 'object',
            description: 'Renders a line chart.',
            properties: {
              component: {const: 'LineChart'},
              series: {
                description:
                  'Array of data series, where each series represents a package or metric line.',
                oneOf: [
                  {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        name: {type: 'string', description: 'Name of the series'},
                        color: {type: 'string', description: 'Hex color code'},
                        data: {
                          type: 'array',
                          description: 'Points along the line',
                          items: {
                            type: 'object',
                            properties: {
                              date: {type: 'string'},
                              value: {type: 'number'},
                            },
                            required: ['value'],
                          },
                        },
                      },
                      required: ['name', 'data'],
                    },
                  },
                  {
                    $ref: 'common_types.json#/$defs/DataBinding',
                  },
                ],
              },
              points: {
                anyOf: [
                  {
                    $ref: 'common_types.json#/$defs/DataBinding',
                  },
                  {
                    type: 'array',
                    items: {
                      $ref: '#/$defs/PointItem',
                    },
                  },
                ],
              },
              config: {
                description: 'Chart configuration object.',
                oneOf: [
                  {
                    type: 'object',
                    properties: {
                      showLegend: {type: 'boolean', description: 'Whether to show the legend'},
                      yAxisLabel: {type: 'string'},
                    },
                  },
                  {
                    $ref: 'common_types.json#/$defs/DataBinding',
                  },
                ],
              },
              center: {
                anyOf: [
                  {
                    type: 'object',
                    properties: {
                      lat: {type: 'number'},
                      lng: {type: 'number'},
                    },
                  },
                  {
                    $ref: 'common_types.json#/$defs/DataBinding',
                  },
                ],
              },
            },
            required: ['component', 'series'],
          },
        },
        $defs: {
          PointItem: {
            type: 'object',
            properties: {
              x: {type: 'number', description: 'X coordinate'},
              y: {type: 'number', description: 'Y coordinate'},
            },
            required: ['x', 'y'],
          },
        },
      });

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain(
        '• LineChart(series, points?, config?, center?)\n' +
          '  - Description: Renders a line chart.\n' +
          '  - series: Array of data series, where each series represents a package or metric line.\n' +
          '    List of maps keys:\n' +
          '    * name - Name of the series\n' +
          '    * color - Hex color code\n' +
          '    * data - Points along the line\n' +
          '      List of maps keys:\n' +
          '      * date\n' +
          '      * value\n' +
          '  - points: List of maps with keys:\n' +
          '    * x - X coordinate\n' +
          '    * y - Y coordinate\n' +
          '  - config: Chart configuration object.\n' +
          '    Map keys:\n' +
          '    * showLegend - Whether to show the legend\n' +
          '    * yAxisLabel\n' +
          '  - center: Map with keys:\n' +
          '    * lat\n' +
          '    * lng',
      );
    });

    it('handles locally flattened wire envelopes, allOf composition, local enum $defs, and local $ref aliases to common_types', () => {
      const cat = catalogFromTestDocument({
        catalogId: 'https://example.com/flattened.json',
        protocolVersion: '1.0',
        components: {
          CompositeWidget: {
            type: 'object',
            description: 'Widget exercising flattened common_types and allOf schemas.',
            properties: {
              component: {const: 'CompositeWidget'},
              title: {
                description: 'Display title.',
                $ref: '#/$defs/common_types_DynamicString',
              },
              iconName: {
                description: 'Icon identifier.',
                oneOf: [
                  {$ref: '#/$defs/StandardIconEnum'},
                  {
                    type: 'object',
                    properties: {
                      svgPath: {type: 'string'},
                    },
                  },
                ],
              },
              settings: {
                description: 'Merged settings object.',
                allOf: [
                  {$ref: '#/$defs/BaseSettings'},
                  {
                    type: 'object',
                    properties: {
                      theme: {type: 'string', description: 'Color theme'},
                    },
                  },
                ],
              },
              rows: {
                type: 'array',
                items: {
                  allOf: [
                    {$ref: '#/$defs/BaseRow'},
                    {
                      properties: {
                        badge: {type: 'string', description: 'Optional row badge'},
                      },
                    },
                  ],
                },
              },
              onTap: {
                $ref: '#/$defs/LocalActionAlias',
              },
              content: {
                $ref: '#/$defs/LocalChildAlias',
              },
            },
            required: ['component', 'title'],
          },
        },
        $defs: {
          common_types_DataBinding: {
            type: 'object',
            properties: {
              '@path': {type: 'string'},
            },
            required: ['@path'],
          },
          common_types_FunctionCall: {
            type: 'object',
            properties: {
              '@call': {type: 'string'},
              args: {type: 'object'},
              returnType: {type: 'string'},
            },
            required: ['@call'],
          },
          common_types_DynamicString: {
            oneOf: [
              {$ref: '#/$defs/common_types_DataBinding'},
              {
                allOf: [
                  {$ref: '#/$defs/common_types_FunctionCall'},
                  {properties: {returnType: {const: 'string'}}},
                ],
              },
              {
                allOf: [
                  {$ref: 'common_types.json#/$defs/FunctionCall'},
                  {properties: {returnType: {const: 'string'}}},
                ],
              },
              {type: 'string'},
            ],
          },
          StandardIconEnum: {
            type: 'string',
            enum: ['home', 'search', 'settings'],
          },
          BaseSettings: {
            type: 'object',
            properties: {
              compact: {type: 'boolean', description: 'Use compact spacing'},
            },
          },
          BaseRow: {
            type: 'object',
            properties: {
              id: {type: 'string', description: 'Row identifier'},
            },
          },
          LocalActionAlias: {
            $ref: 'common_types.json#/$defs/Action',
          },
          LocalChildAlias: {
            $ref: 'common_types.json#/$defs/ComponentId',
          },
        },
      });

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain(
        '• CompositeWidget(title, iconName? (static), settings? (static), rows? (static), onTap? (static), content? (component ID))\n' +
          '  - Description: Widget exercising flattened common_types and allOf schemas.\n' +
          '  - title: Display title.\n' +
          "  - iconName: Icon identifier. Must be one of: 'home', 'search', 'settings'\n" +
          '  - settings: Merged settings object.\n' +
          '    Map keys:\n' +
          '    * compact - Use compact spacing\n' +
          '    * theme - Color theme\n' +
          '  - rows: List of maps with keys:\n' +
          '    * id - Row identifier\n' +
          '    * badge - Optional row badge',
      );
      expect(instructions).not.toContain('@path');
      expect(instructions).not.toContain('@call');
      expect(instructions).not.toContain('returnType');
      expect(instructions).not.toContain('svgPath');
    });

    it('preserves domain map keys with path or primitive event, annotates flattened actions, and handles cyclic $defs', () => {
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/domain_maps_and_cycles',
        protocolVersion: '1.0',
        components: {
          FileLogWidget: {
            type: 'object',
            properties: {
              component: {const: 'FileLogWidget'},
              file: {
                type: 'object',
                properties: {
                  path: {type: 'string', description: 'File path'},
                },
              },
              log: {
                type: 'object',
                properties: {
                  event: {type: 'string', description: 'Log event name'},
                },
                required: ['event'],
              },
              onFlatTap: {
                oneOf: [
                  {
                    type: 'object',
                    properties: {
                      event: {
                        type: 'object',
                        properties: {name: {type: 'string'}},
                        required: ['name'],
                      },
                    },
                    required: ['event'],
                  },
                  {
                    type: 'object',
                    properties: {
                      functionCall: {
                        type: 'object',
                        properties: {'@call': {type: 'string'}},
                        required: ['@call'],
                      },
                    },
                    required: ['functionCall'],
                  },
                ],
              },
              node: {$ref: '#/$defs/CycleNode'},
            },
            required: ['component'],
          },
        },
        $defs: {
          CycleNode: {
            oneOf: [{$ref: '#/$defs/CycleNode'}, {type: 'string'}],
          },
        },
      });
      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain(
        '• FileLogWidget(file? (static), log? (static), onFlatTap? (static), node? (static))',
      );
      expect(instructions).toContain('* path - File path');
      expect(instructions).toContain('* event - Log event name');
      expect(instructions).not.toContain('functionCall');
    });

    it('handles cyclic allOf $defs without stack overflow', () => {
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/cyclic_allof',
        protocolVersion: '1.0',
        components: {
          CyclicAllOfWidget: {
            type: 'object',
            properties: {
              component: {const: 'CyclicAllOfWidget'},
              node: {$ref: '#/$defs/SelfAllOf'},
            },
            required: ['component'],
          },
        },
        $defs: {
          SelfAllOf: {
            allOf: [{$ref: '#/$defs/SelfAllOf'}, {type: 'string'}],
          },
        },
      });
      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain('• CyclicAllOfWidget(node? (static))');
    });

    it('treats inline (non-$ref) allOf wire-envelope branches as wire envelopes', () => {
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/inline_allof_wire',
        protocolVersion: '1.0',
        components: {
          InlineAllOfWireWidget: {
            type: 'object',
            properties: {
              component: {const: 'InlineAllOfWireWidget'},
              label: {
                allOf: [
                  {
                    type: 'object',
                    properties: {'@path': {type: 'string'}},
                    required: ['@path'],
                  },
                  {
                    type: 'object',
                    properties: {extra: {type: 'string'}},
                  },
                ],
              },
            },
            required: ['component'],
          },
        },
      });
      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain('• InlineAllOfWireWidget(label?)');
      expect(instructions).not.toContain('Map with keys:');
    });

    it.each(['oneOf', 'anyOf', 'allOf'] as const)(
      'resolves %s chains of shared local $defs in linear work',
      keyword => {
        // Each definition references the next one twice, so the number of paths to the last
        // definition doubles at every level while the number of definitions grows by one.
        // A union stops at its first branch with properties, so only a last definition
        // without any makes it try every path. An `allOf` merges every branch either way.
        const leaf =
          keyword === 'allOf'
            ? {type: 'object', properties: {leaf: {type: 'string', description: 'Leaf key'}}}
            : {type: 'string'};
        const expected =
          keyword === 'allOf'
            ? '  - node: Map with keys:\n    * leaf - Leaf key'
            : '\u2022 ChainWidget(node? (static))';
        const chainCatalog = (depth: number) => {
          const defs: Record<string, unknown> = {[`D${depth}`]: leaf};
          for (let i = 0; i < depth; i++) {
            defs[`D${i}`] = {
              [keyword]: [{$ref: `#/$defs/D${i + 1}`}, {$ref: `#/$defs/D${i + 1}`}],
            };
          }
          return catalogFromTestDocument({
            catalogId: `test/shared_defs_${keyword}_${depth}`,
            protocolVersion: '1.0',
            components: {
              ChainWidget: {
                type: 'object',
                properties: {
                  component: {const: 'ChainWidget'},
                  node: {$ref: '#/$defs/D0'},
                },
                required: ['component'],
              },
            },
            $defs: defs,
          });
        };

        const dereference = vi.spyOn(CatalogSchemaHelper.prototype, 'dereferenceLocalSchema');
        try {
          const callsAt = (depth: number): number => {
            const cat = chainCatalog(depth);
            const generator = new ExpressPromptGenerator([cat]);
            dereference.mockClear();
            const instructions = generator.generateCatalogInstructions(cat);
            expect(instructions).toContain(expected);
            return dereference.mock.calls.length;
          };
          const shallow = callsAt(6);
          const deep = callsAt(12);
          // Doubling the depth doubles the definitions. Resolving a definition once per path
          // instead of once per call multiplies the work by 58 or more.
          expect(shallow).toBeGreaterThan(0);
          expect(deep).toBeLessThanOrEqual(3 * shallow);
        } finally {
          dereference.mockRestore();
        }
      },
    );

    it('keeps the properties of a local $def that two branches share', () => {
      const cat = catalogFromTestDocument({
        catalogId: 'test/shared_def_two_branches',
        protocolVersion: '1.0',
        components: {
          SharedWidget: {
            type: 'object',
            properties: {
              component: {const: 'SharedWidget'},
              settings: {allOf: [{$ref: '#/$defs/A'}, {$ref: '#/$defs/B'}]},
            },
            required: ['component'],
          },
        },
        $defs: {
          A: {
            allOf: [{$ref: '#/$defs/Shared'}, {type: 'object', properties: {a: {type: 'string'}}}],
          },
          B: {
            oneOf: [{$ref: '#/$defs/Shared'}, {type: 'object', properties: {z: {type: 'string'}}}],
          },
          Shared: {
            oneOf: [{type: 'object', properties: {shared: {type: 'string'}}}],
          },
        },
      });
      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      // `B` resolves to its first branch, `Shared`, although `A` already resolved it.
      expect(instructions).toContain('  - settings: Map with keys:\n    * shared\n    * a');
      expect(instructions).not.toContain('* z');
    });
  });

  describe('Nested structured property expansion', () => {
    it('expands 3-level nested maps and lists of maps for BookingOverview', () => {
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/booking_overview',
        protocolVersion: '1.0',
        components: {
          BookingOverview: {
            type: 'object',
            description: 'Displays a booking summary with a nested confirmation action.',
            properties: {
              component: {const: 'BookingOverview'},
              basketId: {
                type: 'string',
                description: 'Basket id from the booking tool result.',
              },
              confirmAction: {
                description: "The command the card's Confirm sends.",
                anyOf: [
                  {
                    type: 'object',
                    properties: {
                      command: {
                        type: 'object',
                        properties: {
                          name: {type: 'string', minLength: 1},
                          attributes: {
                            anyOf: [
                              {
                                type: 'array',
                                items: {
                                  type: 'object',
                                  properties: {
                                    name: {type: 'string'},
                                    value: {type: ['string', 'null']},
                                  },
                                  required: ['name'],
                                },
                              },
                              {type: 'null'},
                            ],
                          },
                        },
                        required: ['name'],
                      },
                    },
                    required: ['command'],
                  },
                  {type: 'null'},
                ],
              },
            },
            required: ['component', 'basketId'],
          },
        },
      });

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain(
        '• BookingOverview(basketId (static), confirmAction? (static))\n' +
          '  - Description: Displays a booking summary with a nested confirmation action.\n' +
          '  - basketId: Basket id from the booking tool result.\n' +
          "  - confirmAction: The command the card's Confirm sends.\n" +
          '    Map keys:\n' +
          '    * command\n' +
          '      Map keys:\n' +
          '      * name\n' +
          '      * attributes\n' +
          '        List of maps keys:\n' +
          '        * name\n' +
          '        * value',
      );
    });

    it('expands sibling $defs references independently at both property and nested levels', () => {
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/sibling_defs',
        protocolVersion: '1.0',
        components: {
          AddressPair: {
            type: 'object',
            description: 'Displays addresses sharing a local $def.',
            properties: {
              component: {const: 'AddressPair'},
              billing: {
                description: 'Billing address.',
                $ref: '#/$defs/Address',
              },
              shipping: {
                description: 'Shipping address.',
                $ref: '#/$defs/Address',
              },
              route: {
                type: 'object',
                description: 'Route endpoints.',
                properties: {
                  origin: {$ref: '#/$defs/Address'},
                  destination: {$ref: '#/$defs/Address'},
                },
              },
            },
            required: ['component', 'billing'],
          },
        },
        $defs: {
          Address: {
            type: 'object',
            properties: {
              street: {type: 'string'},
              geo: {
                type: 'object',
                properties: {
                  lat: {type: 'number'},
                  lng: {type: 'number'},
                },
              },
            },
          },
        },
      });

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain(
        '  - billing: Billing address.\n' +
          '    Map keys:\n' +
          '    * street\n' +
          '    * geo\n' +
          '      Map keys:\n' +
          '      * lat\n' +
          '      * lng\n' +
          '  - shipping: Shipping address.\n' +
          '    Map keys:\n' +
          '    * street\n' +
          '    * geo\n' +
          '      Map keys:\n' +
          '      * lat\n' +
          '      * lng\n' +
          '  - route: Route endpoints.\n' +
          '    Map keys:\n' +
          '    * origin\n' +
          '      Map keys:\n' +
          '      * street\n' +
          '      * geo\n' +
          '        Map keys:\n' +
          '        * lat\n' +
          '        * lng\n' +
          '    * destination\n' +
          '      Map keys:\n' +
          '      * street\n' +
          '      * geo\n' +
          '        Map keys:\n' +
          '        * lat\n' +
          '        * lng',
      );
    });

    it('stops cleanly on direct and mutual cyclic $defs without repeating ancestor keys', () => {
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/cyclic_nested_defs',
        protocolVersion: '1.0',
        components: {
          GraphWidget: {
            type: 'object',
            description: 'Displays cyclic structures.',
            properties: {
              component: {const: 'GraphWidget'},
              rootNode: {
                description: 'Root node of the tree.',
                $ref: '#/$defs/TreeNode',
              },
              mutual: {
                description: 'Mutually recursive node.',
                $ref: '#/$defs/NodeA',
              },
            },
            required: ['component', 'rootNode'],
          },
        },
        $defs: {
          TreeNode: {
            type: 'object',
            properties: {
              label: {type: 'string'},
              children: {
                type: 'array',
                items: {$ref: '#/$defs/TreeNode'},
              },
            },
          },
          NodeA: {
            type: 'object',
            properties: {
              aName: {type: 'string'},
              bRef: {$ref: '#/$defs/NodeB'},
            },
          },
          NodeB: {
            type: 'object',
            properties: {
              bName: {type: 'string'},
              aRef: {$ref: '#/$defs/NodeA'},
            },
          },
        },
      });

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain(
        '  - rootNode: Root node of the tree.\n' +
          '    Map keys:\n' +
          '    * label\n' +
          '    * children\n' +
          '  - mutual: Mutually recursive node.\n' +
          '    Map keys:\n' +
          '    * aName\n' +
          '    * bRef\n' +
          '      Map keys:\n' +
          '      * bName\n' +
          '      * aRef',
      );
      expect(instructions).not.toContain('List of maps keys:');
      expect(instructions.split('* aName').length - 1).toBe(1);
    });

    it('skips nested protocol wire envelopes (@path and @call) while expanding sibling domain maps', () => {
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/nested_wire_envelopes',
        protocolVersion: '1.0',
        components: {
          EnvelopeCard: {
            type: 'object',
            properties: {
              component: {const: 'EnvelopeCard'},
              payload: {
                type: 'object',
                description: 'Card payload.',
                properties: {
                  title: {
                    description: 'Dynamic title',
                    oneOf: [
                      {
                        type: 'object',
                        properties: {'@path': {type: 'string'}},
                        required: ['@path'],
                      },
                      {
                        type: 'object',
                        properties: {
                          '@call': {type: 'string'},
                          args: {type: 'object'},
                        },
                        required: ['@call'],
                      },
                      {type: 'string'},
                    ],
                  },
                  subtitle: {
                    description: 'Bound subtitle',
                    $ref: 'common_types.json#/$defs/DataBinding',
                  },
                  meta: {
                    type: 'object',
                    description: 'Metadata map',
                    properties: {
                      author: {type: 'string'},
                    },
                  },
                },
              },
            },
            required: ['component', 'payload'],
          },
        },
      });

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain(
        '  - payload: Card payload.\n' +
          '    Map keys:\n' +
          '    * title - Dynamic title\n' +
          '    * subtitle - Bound subtitle\n' +
          '    * meta - Metadata map\n' +
          '      Map keys:\n' +
          '      * author',
      );
      expect(instructions).not.toContain('@path');
      expect(instructions).not.toContain('@call');
      expect(instructions).not.toContain('* args');
    });

    it('gives nested enum schemas precedence over nested object branches', () => {
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/nested_enum_precedence',
        protocolVersion: '1.0',
        components: {
          IconPanel: {
            type: 'object',
            properties: {
              component: {const: 'IconPanel'},
              options: {
                type: 'object',
                description: 'Panel options.',
                properties: {
                  icon: {
                    description: 'Icon selection',
                    oneOf: [
                      {$ref: '#/$defs/IconEnum'},
                      {
                        type: 'object',
                        properties: {
                          svgPath: {type: 'string'},
                        },
                      },
                    ],
                  },
                  theme: {
                    type: 'object',
                    properties: {
                      accent: {type: 'string'},
                    },
                  },
                },
              },
            },
            required: ['component', 'options'],
          },
        },
        $defs: {
          IconEnum: {
            type: 'string',
            enum: ['home', 'search', 'settings'],
          },
        },
      });

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain(
        '  - options: Panel options.\n' +
          '    Map keys:\n' +
          '    * icon - Icon selection\n' +
          '    * theme\n' +
          '      Map keys:\n' +
          '      * accent',
      );
      expect(instructions).not.toContain('svgPath');
    });

    it('truncates recursive structured expansion at depth 20', () => {
      let leaf: Record<string, unknown> = {type: 'string'};
      for (let level = 22; level >= 1; level--) {
        leaf = {
          type: 'object',
          properties: {
            [`level${level}`]: leaf,
          },
        };
      }
      const cat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/depth_cap',
        protocolVersion: '1.0',
        components: {
          DeepChain: {
            type: 'object',
            properties: {
              component: {const: 'DeepChain'},
              root: leaf,
            },
            required: ['component', 'root'],
          },
        },
      });

      const instructions = new ExpressPromptGenerator([cat]).generateCatalogInstructions(cat);
      expect(instructions).toContain('    * level1\n');
      expect(instructions).toContain(`${' '.repeat(2 + 2 * 20)}Map keys:\n`);
      expect(instructions).toContain(`${' '.repeat(2 + 2 * 20)}* level20`);
      expect(instructions).not.toContain('level21');
      expect(instructions).not.toContain('level22');
      expect(instructions).not.toContain(`${' '.repeat(2 + 2 * 21)}Map keys:`);
    });
  });

  describe('Common component property deduplication', () => {
    const countOccurrences = (text: string, needle: string): number =>
      text.split(needle).length - 1;

    it('deduplicates weight once on v1.0 and v0.9 basic catalogs while keeping all signatures and standalone generateComponentSignatures intact', () => {
      for (const cat of [basicCatalogV10, basicCatalogV09]) {
        const generator = new ExpressPromptGenerator([cat]);
        const instructions = generator.generateCatalogInstructions(cat);

        expect(instructions).toContain('## Common Component Properties');
        expect(instructions.indexOf('## Common Component Properties')).toBeLessThan(
          instructions.indexOf('## Positional Component Signatures'),
        );
        expect(
          countOccurrences(instructions, '  - weight: The relative weight of this component'),
        ).toBe(1);
        expect(countOccurrences(instructions, 'weight? (static)')).toBe(cat.components.size);
      }

      // Single-component pruned catalog omits the Common Component Properties section.
      const textOnly = basicCatalogV10.withEntries([basicCatalogV10.components.get('Text')!], []);
      const prunedInstructions = new ExpressPromptGenerator([textOnly]).generateCatalogInstructions(
        textOnly,
      );
      expect(prunedInstructions).not.toContain('## Common Component Properties');
      expect(
        countOccurrences(prunedInstructions, '  - weight: The relative weight of this component'),
      ).toBe(1);

      // Direct generateComponentSignatures() keeps full per-component details.
      const v10Generator = new ExpressPromptGenerator([basicCatalogV10]);
      const directSigs = v10Generator.generateComponentSignatures(
        (v10Generator as unknown as {helpers: Map<string, never>}).helpers.get(basicCatalogV10.id)!,
      );
      expect(
        countOccurrences(directSigs, '  - weight: The relative weight of this component'),
      ).toBe(basicCatalogV10.components.size);
    });

    it('keeps sub-majority (2/4) properties inline and handles overrides, sorting, empty details, and multi-catalog isolation', () => {
      const subMajority = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/sub_majority',
        protocolVersion: '1.0',
        components: {
          CompA: {
            type: 'object',
            properties: {
              component: {const: 'CompA'},
              tag: {type: 'string', description: 'Shared tag.'},
            },
            required: ['component'],
          },
          CompB: {
            type: 'object',
            properties: {
              component: {const: 'CompB'},
              tag: {type: 'string', description: 'Shared tag.'},
            },
            required: ['component'],
          },
          CompC: {
            type: 'object',
            properties: {component: {const: 'CompC'}, title: {type: 'string'}},
            required: ['component'],
          },
          CompD: {
            type: 'object',
            properties: {component: {const: 'CompD'}, label: {type: 'string'}},
            required: ['component'],
          },
        },
      });
      const subInstructions = new ExpressPromptGenerator([subMajority]).generateCatalogInstructions(
        subMajority,
      );
      expect(subInstructions).not.toContain('## Common Component Properties');
      expect(countOccurrences(subInstructions, '  - tag: Shared tag.')).toBe(2);

      const sharedCat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/shared_props',
        protocolVersion: '1.0',
        components: {
          Box: {
            type: 'object',
            properties: {
              component: {const: 'Box'},
              zOrder: {type: 'number', description: 'Stacking order.'},
              alpha: {type: 'number', description: 'Opacity level.'},
              undocumented: {type: 'string'},
            },
            required: ['component'],
          },
          Panel: {
            type: 'object',
            properties: {
              component: {const: 'Panel'},
              zOrder: {type: 'number', description: 'Stacking order.'},
              alpha: {type: 'number', description: 'Opacity level.'},
              undocumented: {type: 'string'},
            },
            required: ['component'],
          },
          Sheet: {
            type: 'object',
            properties: {
              component: {const: 'Sheet'},
              zOrder: {type: 'number', description: 'Sheet-specific stacking order.'},
              alpha: {type: 'number', description: 'Opacity level.'},
              undocumented: {type: 'string'},
            },
            required: ['component'],
          },
        },
      });
      const plainCat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/plain_props',
        protocolVersion: '1.0',
        components: {
          Only: {
            type: 'object',
            properties: {
              component: {const: 'Only'},
              text: {type: 'string', description: 'Text value.'},
            },
            required: ['component'],
          },
        },
      });

      const multiInstructions = new ExpressPromptGenerator([
        sharedCat,
        plainCat,
      ]).generateCatalogInstructions();
      const [sharedSection, plainSection] = multiInstructions.split('# Catalog: test/plain_props');
      expect(sharedSection).toContain(
        '## Common Component Properties\n\n' +
          'Properties shared across components (listed in component signatures below when supported; component-specific notes override these):\n' +
          '  - alpha: Opacity level.\n' +
          '  - zOrder: Stacking order.',
      );
      expect(sharedSection).not.toContain('  - undocumented:');
      expect(countOccurrences(sharedSection, '  - alpha: Opacity level.')).toBe(1);
      expect(countOccurrences(sharedSection, '  - zOrder: Stacking order.')).toBe(1);
      expect(sharedSection).toContain('  - zOrder: Sheet-specific stacking order.');
      expect(plainSection).not.toContain('## Common Component Properties');
      expect(plainSection).toContain('  - text: Text value.');
    });

    it('promotes 2/2 structured properties, blocks promotion when another component leaves the property undocumented, and honors generateComponentSignatures subclass overrides', () => {
      const twoComp = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/two_comp',
        protocolVersion: '1.0',
        components: {
          CardA: {
            type: 'object',
            properties: {
              component: {const: 'CardA'},
              layout: {
                type: 'object',
                description: 'Layout config.',
                properties: {
                  gap: {type: 'number', description: 'Spacing in px'},
                },
              },
              solo: {type: 'string', description: 'Only on CardA.'},
            },
            required: ['component'],
          },
          CardB: {
            type: 'object',
            properties: {
              component: {const: 'CardB'},
              layout: {
                type: 'object',
                description: 'Layout config.',
                properties: {
                  gap: {type: 'number', description: 'Spacing in px'},
                },
              },
            },
            required: ['component'],
          },
        },
      });
      const twoInstructions = new ExpressPromptGenerator([twoComp]).generateCatalogInstructions(
        twoComp,
      );
      expect(twoInstructions).toContain(
        '## Common Component Properties\n\n' +
          'Properties shared across components (listed in component signatures below when supported; component-specific notes override these):\n' +
          '  - layout: Layout config.\n' +
          '    Map keys:\n' +
          '    * gap - Spacing in px',
      );
      expect(countOccurrences(twoInstructions, '  - layout: Layout config.')).toBe(1);
      expect(twoInstructions).toContain(
        '• CardA(layout? (static), solo? (static))\n' +
          '  - solo: Only on CardA.\n' +
          '• CardB(layout? (static))',
      );

      const undocCat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/undoc_prop',
        protocolVersion: '1.0',
        components: {
          CompA: {
            type: 'object',
            properties: {
              component: {const: 'CompA'},
              size: {type: 'number', description: 'Font size in px.'},
            },
            required: ['component'],
          },
          CompB: {
            type: 'object',
            properties: {
              component: {const: 'CompB'},
              size: {type: 'number', description: 'Font size in px.'},
            },
            required: ['component'],
          },
          CompC: {
            type: 'object',
            properties: {
              component: {const: 'CompC'},
              size: {type: 'string'},
            },
            required: ['component'],
          },
        },
      });
      const undocInstructions = new ExpressPromptGenerator([undocCat]).generateCatalogInstructions(
        undocCat,
      );
      expect(undocInstructions).not.toContain('## Common Component Properties');
      expect(countOccurrences(undocInstructions, '  - size: Font size in px.')).toBe(2);

      class CustomPromptGenerator extends ExpressPromptGenerator {
        override generateComponentSignatures(): string {
          return '• CustomOverride()';
        }
      }
      const customInstructions = new CustomPromptGenerator([
        basicCatalogV10,
      ]).generateCatalogInstructions(basicCatalogV10);
      expect(customInstructions).toContain('• CustomOverride()');
      expect(customInstructions).not.toContain('## Common Component Properties');
    });

    it('stops cyclic allOf $defs at depth 1 and bounds diamond $defs expansion', () => {
      const cyclicAllOfCat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/cyclic_allof',
        protocolVersion: '1.0',
        $defs: {
          BaseNode: {
            type: 'object',
            properties: {
              label: {type: 'string'},
            },
          },
          AllOfTreeNode: {
            allOf: [
              {$ref: '#/$defs/BaseNode'},
              {
                type: 'object',
                properties: {
                  children: {
                    type: 'array',
                    items: {$ref: '#/$defs/AllOfTreeNode'},
                  },
                },
              },
            ],
          },
        },
        components: {
          AllOfTree: {
            type: 'object',
            properties: {
              component: {const: 'AllOfTree'},
              rootNode: {$ref: '#/$defs/AllOfTreeNode'},
            },
            required: ['component', 'rootNode'],
          },
        },
      });
      const cyclicInstructions = new ExpressPromptGenerator([
        cyclicAllOfCat,
      ]).generateCatalogInstructions(cyclicAllOfCat);
      expect(cyclicInstructions).toContain(
        '  - rootNode: Map with keys:\n    * label\n    * children',
      );
      expect(cyclicInstructions).not.toContain('    * children\n      List of maps keys:');
      expect(cyclicInstructions).not.toContain('      * label');

      const diamondDefs: Record<string, unknown> = {
        D20: {
          type: 'object',
          properties: {leaf: {type: 'string'}},
        },
      };
      for (let i = 19; i >= 0; i--) {
        diamondDefs[`D${i}`] = {
          type: 'object',
          properties: {
            left: {$ref: `#/$defs/D${i + 1}`},
            right: {$ref: `#/$defs/D${i + 1}`},
          },
        };
      }
      const diamondCat = catalogFromTestDocument({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        catalogId: 'test/diamond_budget',
        protocolVersion: '1.0',
        $defs: diamondDefs,
        components: {
          Diamond: {
            type: 'object',
            properties: {
              component: {const: 'Diamond'},
              root: {$ref: '#/$defs/D0'},
            },
            required: ['component', 'root'],
          },
        },
      });
      const diamondInstructions = new ExpressPromptGenerator([
        diamondCat,
      ]).generateCatalogInstructions(diamondCat);
      expect(diamondInstructions).toContain('  - root: Map with keys:\n    * left');
      const nestedMapHeadings = diamondInstructions.match(/^\s{6,}Map keys:$/gm) ?? [];
      expect(nestedMapHeadings.length).toBe(256);
    });
  });
});
