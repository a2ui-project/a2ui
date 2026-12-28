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

import {Injectable} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {A2uiRendererService, A2UI_RENDERER_CONFIG, provideA2Ui} from './a2ui-renderer.service';
import {BasicCatalog} from '../basic-catalog';
import {
  getMarkdownRenderer,
  isWebComponentImplementation,
  setMarkdownRenderer,
} from '@a2ui/web_core/universal';
import {MarkdownRenderer} from './markdown';

describe('A2uiRendererService', () => {
  let service: A2uiRendererService;
  let mockCatalog: any;

  beforeEach(() => {
    mockCatalog = {
      components: new Map(),
      functions: new Map(),
      get invoker() {
        return (name: string, args: any, ctx: any, ab?: any) => {
          const fn = mockCatalog.functions.get(name);
          if (fn) return fn(args, ctx, ab);
          console.warn(`Function "${name}" not found in catalog`);
          return undefined;
        };
      },
    };

    TestBed.configureTestingModule({
      providers: [
        A2uiRendererService,
        {
          provide: A2UI_RENDERER_CONFIG,
          useValue: {catalogs: [mockCatalog]},
        },
      ],
    });

    service = TestBed.inject(A2uiRendererService);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  describe('initialization', () => {
    beforeEach(() => {
      setMarkdownRenderer(undefined);
    });

    afterEach(() => {
      setMarkdownRenderer(undefined);
    });

    it('should create surfaceGroup', () => {
      expect(service.surfaceGroup).toBeDefined();
    });

    it('should not overwrite web_core global markdown renderer when MarkdownRenderer is in the injector', () => {
      const existing = async (markdown: string) => `<global>${markdown}</global>`;
      setMarkdownRenderer(existing);

      const mockRenderer: MarkdownRenderer = {
        render: jasmine.createSpy('render').and.resolveTo('<p>rendered</p>'),
      };

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          A2uiRendererService,
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [mockCatalog]},
          },
          {
            provide: MarkdownRenderer,
            useValue: mockRenderer,
          },
        ],
      });

      const svc = TestBed.inject(A2uiRendererService);
      expect(svc).toBeTruthy();
      expect(getMarkdownRenderer()).toBe(existing);
      expect(mockRenderer.render).not.toHaveBeenCalled();
    });

    it('should leave web_core global markdown renderer undefined when only DI MarkdownRenderer is provided', () => {
      const mockRenderer: MarkdownRenderer = {
        render: jasmine.createSpy('render').and.resolveTo('<p>rendered</p>'),
      };

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          A2uiRendererService,
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [mockCatalog]},
          },
          {
            provide: MarkdownRenderer,
            useValue: mockRenderer,
          },
        ],
      });

      TestBed.inject(A2uiRendererService);
      expect(getMarkdownRenderer()).toBeUndefined();
    });
  });

  describe('processMessages and processor methods', () => {
    it('should delegate processMessages to MessageProcessor', () => {
      expect(() => service.processMessages([])).not.toThrow();
    });

    it('should delegate processMessagesAsync to MessageProcessor', async () => {
      const spy = spyOn(service.processor, 'processMessagesAsync').and.resolveTo();
      await service.processMessagesAsync({version: '1.0', messages: []});
      expect(spy).toHaveBeenCalledWith({version: '1.0', messages: []});
    });

    it('should delegate processMessagesWithErrors to MessageProcessor and return errors without throwing', () => {
      const errors = service.processMessagesWithErrors([
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'missing',
            components: [{id: 'root', component: 'Text', text: 'Hi'}],
          },
        },
      ]);
      expect(errors.length).toBe(1);
      expect(errors[0].version).toBe('1.0');
      expect(errors[0].error.code).toBe('INTEGRITY_ERROR');
      expect(errors[0].error.surfaceId).toBe('missing');

      const spy = spyOn(service.processor, 'processMessagesWithErrors').and.returnValue([]);
      const context = {isUserActivated: true};
      service.processMessagesWithErrors([], context);
      expect(spy).toHaveBeenCalledWith([], context);
    });

    it('should delegate getRendererCapabilities and getRendererDataModel to MessageProcessor', () => {
      const basicCat = new BasicCatalog();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideA2Ui({catalogs: [basicCat]})],
      });
      const svc = TestBed.inject(A2uiRendererService);

      const caps = svc.getRendererCapabilities({versions: ['1.0']});
      expect(caps['1.0']?.supportedCatalogIds).toEqual([basicCat.id]);

      expect(svc.getRendererDataModel('1.0')).toBeUndefined();

      svc.processMessages([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's1',
            catalogId: basicCat.id,
            sendDataModel: true,
            dataModel: {name: 'Ada'},
          },
        },
      ]);
      expect(svc.getRendererDataModel('1.0')).toEqual({
        version: '1.0',
        surfaces: {s1: {name: 'Ada'}},
      });
    });

    it('should delegate callAgentFunction to MessageProcessor', async () => {
      const spy = spyOn(service.processor, 'callAgentFunction').and.resolveTo('ok');
      const result = await service.callAgentFunction('surf1', 'myFn', {a: 1});
      expect(result).toBe('ok');
      expect(spy).toHaveBeenCalledWith('surf1', {call: 'myFn', args: {a: 1}} as any, undefined);
    });
  });

  describe('ngOnDestroy', () => {
    it('should dispose processor and surfaceGroup', () => {
      const processorDisposeSpy = spyOn(service.processor, 'dispose').and.callThrough();
      const surfaceGroupDisposeSpy = spyOn(
        service.surfaceGroup as any,
        'dispose',
      ).and.callThrough();

      service.ngOnDestroy();

      expect(processorDisposeSpy).toHaveBeenCalled();
      expect(surfaceGroupDisposeSpy).toHaveBeenCalled();
    });
  });
});

describe('provideA2Ui', () => {
  it('should provide the configuration and allow A2uiRendererService to be instantiated', () => {
    const mockCatalog = {
      components: new Map(),
      functions: new Map(),
    };
    TestBed.configureTestingModule({
      providers: [provideA2Ui({catalogs: [mockCatalog as any]})],
    });
    const config = TestBed.inject(A2UI_RENDERER_CONFIG);
    expect(config).toEqual({catalogs: [mockCatalog as any]});

    const service = TestBed.inject(A2uiRendererService);
    expect(service).toBeTruthy();
  });

  it('should support providing the configuration via a factory function', () => {
    const mockCatalog = {
      components: new Map(),
      functions: new Map(),
    };
    TestBed.configureTestingModule({
      providers: [provideA2Ui(() => ({catalogs: [mockCatalog as any]}))],
    });
    const config = TestBed.inject(A2UI_RENDERER_CONFIG);
    expect(config).toEqual({catalogs: [mockCatalog as any]});

    const service = TestBed.inject(A2uiRendererService);
    expect(service).toBeTruthy();
  });

  it('should provide BasicCatalog in configuration', () => {
    const basicCat = new BasicCatalog();
    TestBed.configureTestingModule({
      providers: [provideA2Ui({catalogs: [basicCat]})],
    });
    const config = TestBed.inject(A2UI_RENDERER_CONFIG);
    expect(config.catalogs).toBeDefined();
    expect(config.catalogs!.length).toBe(1);
    const catalog = config.catalogs![0];
    expect(catalog.components.size).toBe(18);
    for (const comp of catalog.components.values()) {
      expect(isWebComponentImplementation(comp)).toBeTrue();
    }
  });

  it('should support custom catalogs extending BasicCatalog', () => {
    @Injectable()
    class CustomCatalog extends BasicCatalog {}

    TestBed.configureTestingModule({
      providers: [
        provideA2Ui({catalogs: [new CustomCatalog()]}),
        {provide: CustomCatalog, useClass: CustomCatalog},
      ],
    });

    const customCatalog = TestBed.inject(CustomCatalog);
    expect(customCatalog.components.size).toBe(18);
    for (const comp of customCatalog.components.values()) {
      expect(isWebComponentImplementation(comp)).toBeTrue();
    }
  });

  it('should forward processorOptions with unifiedOutbound and route surface actions to outboundListener', async () => {
    const basicCat = new BasicCatalog();
    const outboundMessages: unknown[] = [];
    const actionHandler = jasmine.createSpy('actionHandler');
    TestBed.configureTestingModule({
      providers: [
        provideA2Ui({
          catalogs: [basicCat],
          actionHandler,
          processorOptions: {
            outboundListener: msg => {
              outboundMessages.push(msg);
            },
            unifiedOutbound: true,
          },
        }),
      ],
    });

    const svc = TestBed.inject(A2uiRendererService);
    svc.processMessages([
      {
        version: '1.0',
        createSurface: {surfaceId: 's1', catalogId: basicCat.id},
      },
    ]);
    await svc.surfaceGroup
      .getSurface('s1')!
      .dispatchAction({event: {name: 'click', context: {ok: true}}}, 'btn-1');

    expect(outboundMessages.length).toBe(1);
    expect(outboundMessages[0]).toEqual(
      jasmine.objectContaining({
        version: '1.0',
        action: jasmine.objectContaining({
          name: 'click',
          surfaceId: 's1',
          sourceComponentId: 'btn-1',
          context: {ok: true},
        }),
      }),
    );
    expect(actionHandler).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        name: 'click',
        surfaceId: 's1',
        sourceComponentId: 'btn-1',
        context: {ok: true},
      }),
    );
  });
});
