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

import {TestBed, ComponentFixture} from '@angular/core/testing';
import {By} from '@angular/platform-browser';
import {ComponentHostComponent} from './component-host.component';
import {A2uiRendererService} from './a2ui-renderer.service';
import {
  A2uiMetadata,
  ComponentApi,
  ComponentContext,
  ComponentModel,
  NodeResolver,
  SurfaceModel,
  getValue,
} from '@a2ui/web_core';
import {
  A2UI_ELEMENT_CONNECTED_EVENT,
  WebComponentImplementation,
  getMarkdownRenderer,
  setMarkdownRenderer,
} from '@a2ui/web_core/universal';
import {ComponentIdSchema, DynamicStringSchema} from '@a2ui/web_core/v0_9';
import {A2uiColumn, A2uiText} from '@a2ui/web_core/v0_9/basic_catalog';
import {
  ChangeDetectionStrategy,
  Component,
  EnvironmentInjector,
  EventEmitter,
  InjectionToken,
  Injector,
  Input,
  NgZone,
  Type,
  computed,
  createComponent,
  inject,
  input,
} from '@angular/core';
import {CatalogComponent} from './catalog_component';
import {CatalogComponentInstance} from './catalog_component_instance';
import {A2UI_RENDERER_CONFIG} from './a2ui-renderer.service';
import {provideMarkdownRenderer} from './markdown';
import {SurfaceComponent} from './surface.component';
import {
  AngularCatalog,
  type AngularCatalogComponent,
  createComponentImplementation,
} from '../catalog/types';
import {initializeAngularReactivity} from './reactivity';
import {ComponentBinder} from './component-binder.service';
import {SurfaceNodeResolver} from './surface-node-resolver.service';
import {z} from 'zod';

@Component({
  selector: 'test-child',
  template: '<div>Child Component</div>',
})
class TestChildComponent {
  @Input() props: any;
  @Input() surfaceId?: string;
  @Input() componentId?: string;
  @Input() dataContextPath?: string;
  readonly metadata = input<A2uiMetadata | undefined>(undefined);
  readonly extensions = computed(() => this.metadata()?.extensions);
}

@Component({
  selector: 'test-other-child',
  template: '<div>Other Child Component</div>',
})
class TestOtherChildComponent {
  @Input() props!: {text: {value: () => string}};
  @Input() surfaceId?: string;
  @Input() componentId?: string;
  @Input() dataContextPath?: string;
}

const TestTypeApi = {
  name: 'TestType',
  schema: z.object({text: DynamicStringSchema.optional(), other: DynamicStringSchema.optional()}),
} satisfies ComponentApi;
const OtherTypeApi = {
  name: 'OtherType',
  schema: z.object({text: DynamicStringSchema.optional()}),
};

/** Flushes root effects (the resolver updates node props in effects) and the fixture view. */
function flush(fixture: ComponentFixture<unknown>) {
  TestBed.tick();
  fixture.detectChanges();
}

/** Waits for `EventSource` listeners that are delivered asynchronously. */
const settle = () => new Promise<void>(resolve => setTimeout(resolve));

describe('ComponentHostComponent', () => {
  let component: ComponentHostComponent;
  let fixture: ComponentFixture<ComponentHostComponent>;
  let mockRendererService: any;
  let catalog: AngularCatalog;
  let surface: SurfaceModel<any>;
  let mockSurfaceGroup: any;

  function addRoot(type: string, props: Record<string, unknown>) {
    surface.componentsModel.addComponent(new ComponentModel('root', type, props, catalog));
  }

  beforeEach(async () => {
    mockRendererService = {
      surfaceGroup: undefined,
    };

    TestBed.configureTestingModule({
      imports: [ComponentHostComponent],
      providers: [{provide: A2uiRendererService, useValue: mockRendererService}],
    });
    // Angular reactivity must be in place before any `NodeResolver` or `SurfaceModel`
    // signal is created, exactly as `provideA2Ui` guarantees in an application.
    initializeAngularReactivity(TestBed.inject(EnvironmentInjector));

    catalog = new AngularCatalog('test-catalog', '0.9', [
      createComponentImplementation(
        TestTypeApi,
        TestChildComponent as unknown as Type<CatalogComponentInstance>,
      ),
      createComponentImplementation(
        OtherTypeApi,
        TestOtherChildComponent as unknown as Type<CatalogComponentInstance>,
      ),
    ]);
    surface = new SurfaceModel('surf1', catalog);
    addRoot('TestType', {text: 'Hello'});

    mockSurfaceGroup = {
      getSurface: jasmine.createSpy('getSurface').and.returnValue(surface),
    };
    mockRendererService.surfaceGroup = mockSurfaceGroup;

    fixture = TestBed.createComponent(ComponentHostComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('componentKey', {id: 'root', basePath: '/'});
    fixture.componentRef.setInput('surfaceId', 'surf1');
  });

  it('should be created', () => {
    expect(component).toBeTruthy();
  });

  describe('Selectors', () => {
    async function mountHost<T>(hostType: Type<T>): Promise<ComponentFixture<T>> {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [hostType],
        providers: [{provide: A2uiRendererService, useValue: mockRendererService}],
      }).compileComponents();
      initializeAngularReactivity(TestBed.inject(EnvironmentInjector));

      const hostFixture = TestBed.createComponent(hostType);
      flush(hostFixture);
      return hostFixture;
    }

    it('should mount with the <a2ui-component-host> selector', async () => {
      @Component({
        imports: [ComponentHostComponent],
        template: '<a2ui-component-host [componentKey]="key" surfaceId="surf1" />',
        changeDetection: ChangeDetectionStrategy.OnPush,
      })
      class Host {
        key = {id: 'root', basePath: '/'};
      }

      const hostFixture = await mountHost(Host);
      const hostEl: HTMLElement | null =
        hostFixture.nativeElement.querySelector('a2ui-component-host');
      expect(hostEl).toBeTruthy();
      expect(hostEl?.textContent).toContain('Child Component');
      expect(hostFixture.debugElement.query(By.directive(ComponentHostComponent))).toBeTruthy();
    });

    it('should mount with the deprecated <a2ui-v09-component-host> selector alias', async () => {
      @Component({
        imports: [ComponentHostComponent],
        template: '<a2ui-v09-component-host [componentKey]="key" surfaceId="surf1" />',
        changeDetection: ChangeDetectionStrategy.OnPush,
      })
      class Host {
        key = {id: 'root', basePath: '/'};
      }

      const hostFixture = await mountHost(Host);
      const hostEl: HTMLElement | null =
        hostFixture.nativeElement.querySelector('a2ui-v09-component-host');
      expect(hostEl).toBeTruthy();
      expect(hostEl?.textContent).toContain('Child Component');
      expect(hostFixture.debugElement.query(By.directive(ComponentHostComponent))).toBeTruthy();
    });

    it('should infer an a2ui-component-host element when created with createComponent', () => {
      const ref = createComponent(ComponentHostComponent, {
        environmentInjector: TestBed.inject(EnvironmentInjector),
      });
      try {
        ref.setInput('componentKey', {id: 'root', basePath: '/'});
        ref.setInput('surfaceId', 'surf1');
        TestBed.tick();
        ref.changeDetectorRef.detectChanges();

        const hostEl = ref.location.nativeElement as HTMLElement;
        expect(hostEl.localName).toBe('a2ui-component-host');
        expect(hostEl.textContent).toContain('Child Component');
      } finally {
        ref.destroy();
      }
    });
  });

  describe('Component Initialization', () => {
    it('should resolve component type and bind props from the resolved node', () => {
      const bindNodeSpy = spyOn(TestBed.inject(ComponentBinder), 'bindNode').and.callThrough();
      const bindSpy = spyOn(TestBed.inject(ComponentBinder), 'bind').and.callThrough();
      fixture.detectChanges();

      const childDebugElement = fixture.debugElement.query(By.directive(TestChildComponent));
      expect(childDebugElement).toBeTruthy();

      const childInstance = childDebugElement.componentInstance as TestChildComponent;
      expect(childInstance.props).toBeTruthy();
      expect(childInstance.props.text.value()).toBe('Hello');
      expect(childInstance.surfaceId).toBe('surf1');
      expect(childInstance.componentId).toBe('root');
      expect(childInstance.dataContextPath).toBe('/');

      expect(bindNodeSpy).toHaveBeenCalledTimes(1);
      expect(bindSpy).not.toHaveBeenCalled();
      expect(mockSurfaceGroup.getSurface).toHaveBeenCalledWith('surf1');
    });

    it('should update props when component model is updated', async () => {
      fixture.detectChanges();

      const childDebugElement = fixture.debugElement.query(By.directive(TestChildComponent));
      const childInstance = childDebugElement.componentInstance as TestChildComponent;
      expect(childInstance.props.text.value()).toBe('Hello');

      const rootModel = surface.componentsModel.get('root')!;
      rootModel.properties = {text: 'Hello', other: 'new value'};
      await settle();
      flush(fixture);

      expect(childInstance.props.other.value()).toBe('new value');
    });

    it('should bind and update metadata and extensions when component metadata changes', () => {
      const rootModel = surface.componentsModel.get('root')!;
      rootModel.metadata = {extensions: {badge: 'initial'}};
      fixture.detectChanges();

      const childInstance = fixture.debugElement.query(By.directive(TestChildComponent))
        .componentInstance as TestChildComponent;
      expect(childInstance.metadata()).toEqual({extensions: {badge: 'initial'}});
      expect(childInstance.extensions()).toEqual({badge: 'initial'});

      rootModel.setExtension('badge', 'updated');
      flush(fixture);
      expect(childInstance.metadata()).toEqual({extensions: {badge: 'updated'}});
      expect(childInstance.extensions()).toEqual({badge: 'updated'});

      rootModel.removeExtension('badge');
      flush(fixture);
      expect(childInstance.metadata()).toBeUndefined();
      expect(childInstance.extensions()).toBeUndefined();
    });

    it('should update bound values when the data model changes', () => {
      surface.dataModel.set('/greeting', 'Hi');
      surface.componentsModel.get('root')!.properties = {text: {path: '/greeting'}};
      fixture.detectChanges();

      const childInstance = fixture.debugElement.query(By.directive(TestChildComponent))
        .componentInstance as TestChildComponent;
      expect(childInstance.props.text.value()).toBe('Hi');

      surface.dataModel.set('/greeting', 'Hello again');
      flush(fixture);
      expect(childInstance.props.text.value()).toBe('Hello again');
    });

    it('should write back through onUpdate for writable bindings', () => {
      surface.dataModel.set('/greeting', 'Hi');
      surface.componentsModel.get('root')!.properties = {text: {path: '/greeting'}};
      fixture.detectChanges();

      const childInstance = fixture.debugElement.query(By.directive(TestChildComponent))
        .componentInstance as TestChildComponent;
      childInstance.props.text.onUpdate('Typed');
      expect(surface.dataModel.get('/greeting')).toBe('Typed');
    });

    // MessageProcessor handles a type change by replacing the ComponentModel under the same id.
    function replaceRoot(type: string, props: Record<string, unknown>) {
      surface.componentsModel.removeComponent('root');
      addRoot(type, props);
    }

    it('should re-resolve the rendered component when its type changes in place', () => {
      fixture.detectChanges();
      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeTruthy();

      replaceRoot('OtherType', {text: 'World'});
      fixture.detectChanges();

      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeFalsy();
      const other = fixture.debugElement.query(By.directive(TestOtherChildComponent));
      expect(other).toBeTruthy();
      expect((other.componentInstance as TestOtherChildComponent).props.text.value()).toBe('World');
    });

    it('should bind the replacement node exactly once after a type change', async () => {
      fixture.detectChanges();

      const bindNodeSpy = spyOn(TestBed.inject(ComponentBinder), 'bindNode').and.callThrough();
      replaceRoot('OtherType', {text: 'World'});
      await new Promise<void>(resolve => setTimeout(resolve));
      fixture.detectChanges();

      expect(bindNodeSpy).toHaveBeenCalledTimes(1);
      expect(fixture.debugElement.query(By.directive(TestOtherChildComponent))).toBeTruthy();
    });

    it('should still re-resolve after a type change to a type missing from the catalog', () => {
      fixture.detectChanges();
      expect(fixture.nativeElement.getAttribute('data-a2ui-id')).toBe('root');
      const consoleErrorSpy = spyOn(console, 'error');

      replaceRoot('UnknownType', {});
      fixture.detectChanges();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Component type "UnknownType" not found in catalog "test-catalog"',
      );
      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeFalsy();
      expect(fixture.nativeElement.hasAttribute('data-a2ui-id')).toBeFalse();

      replaceRoot('OtherType', {text: 'World'});
      fixture.detectChanges();
      expect(fixture.debugElement.query(By.directive(TestOtherChildComponent))).toBeTruthy();
      expect(fixture.nativeElement.getAttribute('data-a2ui-id')).toBe('root');
    });

    it('should warn and return if surface not found', () => {
      const consoleWarnSpy = spyOn(console, 'warn');
      mockSurfaceGroup.getSurface.and.returnValue(null);

      fixture.detectChanges();

      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeFalsy();
      expect(consoleWarnSpy).toHaveBeenCalledWith('Surface surf1 not found. Waiting for it...');
    });

    it('should wait for surface creation and render component when surface arrives asynchronously', () => {
      const surfaceCreatedEmitter = new EventEmitter<SurfaceModel<ComponentApi>>();
      mockSurfaceGroup.onSurfaceCreated = surfaceCreatedEmitter;
      mockSurfaceGroup.getSurface.and.returnValue(null);

      fixture.detectChanges();
      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeFalsy();

      mockSurfaceGroup.getSurface.and.returnValue(surface);
      surfaceCreatedEmitter.emit(surface);
      fixture.detectChanges();

      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeTruthy();
    });

    it('should handle synchronous surface creation and unsubscribe cleanly', () => {
      const mockSubscription = {unsubscribe: jasmine.createSpy('unsubscribe')};
      mockSurfaceGroup.onSurfaceCreated = {
        subscribe: jasmine
          .createSpy('subscribe')
          .and.callFake((callback: (s: SurfaceModel<any>) => void) => {
            callback(surface);
            return mockSubscription;
          }),
      };
      // First call returns null (not found), second call returns the surface (found)
      mockSurfaceGroup.getSurface.and.returnValues(null, surface);

      fixture.detectChanges();

      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeTruthy();
      expect(mockSubscription.unsubscribe).toHaveBeenCalledOnceWith();
    });

    it('should warn and wait when the component is not yet in the surface', () => {
      const consoleWarnSpy = spyOn(console, 'warn');
      surface.componentsModel.removeComponent('root');

      fixture.detectChanges();

      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeFalsy();
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        'Component root not found in surface surf1. Waiting for it...',
      );

      addRoot('TestType', {text: 'Late'});
      fixture.detectChanges();
      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeTruthy();
    });

    it('should error and return if component type not in catalog', () => {
      const consoleErrorSpy = spyOn(console, 'error');
      surface.componentsModel.removeComponent('root');
      addRoot('Missing', {});

      fixture.detectChanges();

      expect(fixture.debugElement.query(By.directive(TestChildComponent))).toBeFalsy();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Component type "Missing" not found in catalog "test-catalog"',
      );
    });

    it('should trigger destroyRef on destroy', () => {
      fixture.detectChanges();
      fixture.destroy();
      expect(component).toBeTruthy();
    });

    it('should execute setup inside the Angular Zone when surface is created asynchronously', () => {
      const surfaceCreatedEmitter = new EventEmitter<SurfaceModel<ComponentApi>>();
      mockSurfaceGroup.onSurfaceCreated = surfaceCreatedEmitter;
      mockSurfaceGroup.getSurface.and.returnValue(null);

      fixture.detectChanges();

      mockSurfaceGroup.getSurface.and.returnValue(surface);
      const runSpy = spyOn(TestBed.inject(NgZone), 'run').and.callThrough();
      surfaceCreatedEmitter.emit(surface);

      expect(runSpy).toHaveBeenCalled();
    });

    it('should run property updates inside the Angular Zone when component model updates', async () => {
      fixture.detectChanges();

      const runSpy = spyOn(TestBed.inject(NgZone), 'run').and.callThrough();
      surface.componentsModel.get('root')!.properties = {text: 'Hello', other: 'new value'};
      await settle();

      expect(runSpy).toHaveBeenCalled();
    });

    it('should render components constructed with the 3-argument ComponentModel overload', () => {
      surface.componentsModel.removeComponent('root');
      surface.componentsModel.addComponent(
        new ComponentModel('root', 'TestType', {text: 'Legacy'}),
      );

      fixture.detectChanges();

      const childDebugElement = fixture.debugElement.query(By.directive(TestChildComponent));
      expect(childDebugElement).toBeTruthy();
      expect((childDebugElement.componentInstance as TestChildComponent).props.text.value()).toBe(
        'Legacy',
      );
    });

    it('should tolerate partial surface and component mocks that omit defaultCatalog and event emitters', () => {
      const partialSurface = {
        id: 'partial-surf',
        catalog,
        componentsModel: new Map([
          [
            'root',
            {
              id: 'root',
              type: 'TestType',
              properties: {text: 'Partial mock'},
            },
          ],
        ]),
      };
      mockSurfaceGroup.getSurface.and.returnValue(partialSurface);

      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', 'root');
      testFixture.componentRef.setInput('surfaceId', 'partial-surf');
      expect(() => testFixture.detectChanges()).not.toThrow();

      const childDebugElement = testFixture.debugElement.query(By.directive(TestChildComponent));
      expect(childDebugElement).toBeTruthy();
      expect((childDebugElement.componentInstance as TestChildComponent).props.text.value()).toBe(
        'Partial mock',
      );
      testFixture.destroy();
    });

    it('should tolerate partial surface mocks with an empty catalog map without throwing', () => {
      const consoleErrorSpy = spyOn(console, 'error');
      const partialSurface = {
        id: 'empty-mock-surf',
        catalog: {
          id: 'mock-catalog',
          components: new Map(),
        },
        componentsModel: new Map([
          [
            'root',
            {
              id: 'root',
              type: 'MissingType',
              properties: {},
            },
          ],
        ]),
      };
      mockSurfaceGroup.getSurface.and.returnValue(partialSurface);

      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', 'root');
      testFixture.componentRef.setInput('surfaceId', 'empty-mock-surf');
      expect(() => testFixture.detectChanges()).not.toThrow();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Component type "MissingType" not found in catalog "mock-catalog"',
      );
      testFixture.destroy();
    });
  });

  describe('Node resolution', () => {
    it('should render a child that arrives after the parent was mounted', async () => {
      @Component({
        selector: 'test-parent-with-child',
        imports: [ComponentHostComponent],
        template:
          '<a2ui-v09-component-host [componentKey]="props.child.value()" [surfaceId]="surfaceId!" />',
      })
      class TestParentComponent {
        @Input() props: any;
        @Input() surfaceId?: string;
        @Input() componentId?: string;
        @Input() dataContextPath?: string;
      }
      const lateCatalog = new AngularCatalog('late-catalog', '0.9', [
        createComponentImplementation(
          {name: 'Parent', schema: z.object({child: ComponentIdSchema})},
          TestParentComponent as unknown as Type<CatalogComponentInstance>,
        ),
        createComponentImplementation(
          TestTypeApi,
          TestChildComponent as unknown as Type<CatalogComponentInstance>,
        ),
      ]);
      const lateSurface = new SurfaceModel('late-surf', lateCatalog);
      lateSurface.componentsModel.addComponent(
        new ComponentModel('root', 'Parent', {child: 'leaf'}, lateCatalog),
      );
      mockSurfaceGroup.getSurface.and.returnValue(lateSurface);

      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', 'root');
      testFixture.componentRef.setInput('surfaceId', 'late-surf');
      flush(testFixture);
      expect(testFixture.debugElement.query(By.directive(TestParentComponent))).toBeTruthy();
      expect(testFixture.debugElement.query(By.directive(TestChildComponent))).toBeFalsy();

      lateSurface.componentsModel.addComponent(
        new ComponentModel('leaf', 'TestType', {text: 'Late leaf'}, lateCatalog),
      );
      await settle();
      flush(testFixture);
      flush(testFixture);

      const leaf = testFixture.debugElement.query(By.directive(TestChildComponent));
      expect(leaf).toBeTruthy();
      expect((leaf.componentInstance as TestChildComponent).props.text.value()).toBe('Late leaf');
      testFixture.destroy();
    });

    it('should render a child reference that carries its node without searching the tree', () => {
      const childCatalog = new AngularCatalog('child-catalog', '0.9', [
        createComponentImplementation(
          {name: 'Parent', schema: z.object({child: ComponentIdSchema})},
          TestOtherChildComponent as unknown as Type<CatalogComponentInstance>,
        ),
        createComponentImplementation(
          TestTypeApi,
          TestChildComponent as unknown as Type<CatalogComponentInstance>,
        ),
      ]);
      const childSurface = new SurfaceModel('child-surf', childCatalog);
      childSurface.componentsModel.addComponent(
        new ComponentModel('root', 'Parent', {child: 'leaf'}, childCatalog),
      );
      childSurface.componentsModel.addComponent(
        new ComponentModel('leaf', 'TestType', {text: 'Leaf'}, childCatalog),
      );
      mockSurfaceGroup.getSurface.and.returnValue(childSurface);

      const resolver = new NodeResolver(childSurface);
      const rootNode = getValue(resolver.rootNode)!;
      const childRef = TestBed.inject(ComponentBinder).bindNode(rootNode)['child'].value() as any;
      expect(childRef.id).toBe('leaf');
      expect(childRef.node).toBeTruthy();

      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', childRef);
      testFixture.componentRef.setInput('surfaceId', 'child-surf');
      testFixture.detectChanges();

      const leaf = testFixture.debugElement.query(By.directive(TestChildComponent));
      expect(leaf).toBeTruthy();
      expect((leaf.componentInstance as TestChildComponent).props.text.value()).toBe('Leaf');
      expect((leaf.componentInstance as TestChildComponent).componentId).toBe('leaf');
      testFixture.destroy();
      resolver.dispose();
    });

    it('should share the resolver provided by SurfaceNodeResolver', () => {
      const shared = new SurfaceNodeResolver();
      const resolverForSpy = spyOn(shared, 'resolverFor').and.callThrough();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        imports: [ComponentHostComponent],
        providers: [
          {provide: A2uiRendererService, useValue: mockRendererService},
          {provide: SurfaceNodeResolver, useValue: shared},
        ],
      });
      initializeAngularReactivity(TestBed.inject(EnvironmentInjector));

      const first = TestBed.createComponent(ComponentHostComponent);
      first.componentRef.setInput('componentKey', 'root');
      first.componentRef.setInput('surfaceId', 'surf1');
      first.detectChanges();
      const second = TestBed.createComponent(ComponentHostComponent);
      second.componentRef.setInput('componentKey', 'root');
      second.componentRef.setInput('surfaceId', 'surf1');
      second.detectChanges();

      expect(resolverForSpy).toHaveBeenCalledTimes(2);
      expect(shared.resolverFor(surface)).toBe(shared.resolverFor(surface));
      expect(first.debugElement.query(By.directive(TestChildComponent))).toBeTruthy();
      expect(second.debugElement.query(By.directive(TestChildComponent))).toBeTruthy();
      first.destroy();
      second.destroy();
      shared.ngOnDestroy();
    });
  });

  describe('Template rendering', () => {
    it('should render the resolved component', () => {
      fixture.detectChanges();
      expect(fixture.nativeElement.innerHTML).toContain('Child Component');
    });

    it('should mark the host with the component id as data-a2ui-id once the component resolves', () => {
      spyOn(console, 'warn');
      surface.componentsModel.removeComponent('root');
      fixture.detectChanges();
      expect(fixture.nativeElement.hasAttribute('data-a2ui-id')).toBeFalse();

      addRoot('TestType', {text: 'Late'});
      fixture.detectChanges();
      expect(fixture.nativeElement.getAttribute('data-a2ui-id')).toBe('root');
    });

    class MockWcElement extends HTMLElement {
      context: any;
      node: any;
    }
    const mockWcImpl: WebComponentImplementation = {
      name: 'WcType',
      schema: z.object({label: z.string().optional()}),
      tagName: 'mock-host-wc',
      element: MockWcElement,
    };

    function useCatalog(entries: unknown[]): AngularCatalog {
      const next = new AngularCatalog('test-catalog', '0.9', entries as any);
      surface = new SurfaceModel('surf1', next);
      mockSurfaceGroup.getSurface.and.returnValue(surface);
      return next;
    }

    it('should render and update universal Web Components', () => {
      if (!customElements.get('mock-host-wc')) {
        customElements.define('mock-host-wc', MockWcElement);
      }
      const wcCatalog = useCatalog([mockWcImpl]);
      surface.componentsModel.addComponent(
        new ComponentModel('root', 'WcType', {label: 'Click me'}, wcCatalog),
      );

      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', 'root');
      testFixture.componentRef.setInput('surfaceId', 'surf1');
      testFixture.detectChanges();

      const wcEl = testFixture.nativeElement.querySelector('mock-host-wc') as MockWcElement;
      expect(wcEl).toBeTruthy();
      expect(wcEl.node.componentId).toBe('root');
      expect(wcEl.context).toBeUndefined();
      // The Web Component carries the id, so a query by id matches one element.
      expect(wcEl.getAttribute('data-a2ui-id')).toBe('root');
      expect(testFixture.nativeElement.hasAttribute('data-a2ui-id')).toBeFalse();

      surface.componentsModel.get('root')!.properties = {label: 'Updated label'};
      flush(testFixture);
      expect(wcEl.node.componentId).toBe('root');
      testFixture.destroy();
    });

    it('should render Angular-backed entries natively at the host', () => {
      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', 'root');
      testFixture.componentRef.setInput('surfaceId', 'surf1');
      testFixture.detectChanges();

      expect(testFixture.debugElement.query(By.directive(TestChildComponent))).toBeTruthy();
      expect(testFixture.nativeElement.querySelector('test-child')).toBeTruthy();
      expect(testFixture.nativeElement.querySelector('a2ui-ng-testtype')).toBeNull();
      expect(testFixture.nativeElement.getAttribute('data-a2ui-id')).toBe('root');
      testFixture.destroy();
    });

    it('should update data-a2ui-id when componentKey switches to a different component', () => {
      const switchCatalog = useCatalog([
        createComponentImplementation(
          {name: 'Parent', schema: z.object({child: ComponentIdSchema})},
          TestOtherChildComponent as unknown as Type<CatalogComponentInstance>,
        ),
        createComponentImplementation(
          TestTypeApi,
          TestChildComponent as unknown as Type<CatalogComponentInstance>,
        ),
      ]);
      surface.componentsModel.addComponent(
        new ComponentModel('root', 'Parent', {child: 'other'}, switchCatalog),
      );
      surface.componentsModel.addComponent(
        new ComponentModel('other', 'TestType', {text: 'Other'}, switchCatalog),
      );

      fixture.detectChanges();
      expect(fixture.nativeElement.getAttribute('data-a2ui-id')).toBe('root');

      fixture.componentRef.setInput('componentKey', 'other');
      fixture.detectChanges();
      expect(fixture.nativeElement.getAttribute('data-a2ui-id')).toBe('other');
    });

    it('mounts plain Angular catalog entries via NgComponentOutlet at the host while universal containers render <a2ui-ng-*>', async () => {
      @Component({
        selector: 'test-plain-hosted',
        template: '<span class="plain-hosted">{{ props()?.text?.value() }}</span>',
      })
      class PlainHostedComponent extends CatalogComponent<typeof TestTypeApi> {}

      const plainEntry = {
        name: 'PlainHosted',
        schema: TestTypeApi.schema,
        component: PlainHostedComponent,
      };
      const mixedCatalog = new AngularCatalog('mixed-catalog', '0.9', [A2uiColumn, plainEntry]);

      @Component({
        selector: 'test-mixed-host',
        imports: [SurfaceComponent],
        providers: [
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [mixedCatalog]},
          },
          A2uiRendererService,
        ],
        template:
          '<a2ui-surface class="direct-surface" surfaceId="s-direct" />' +
          '<a2ui-surface class="nested-surface" surfaceId="s-nested" />',
      })
      class TestMixedHostComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({imports: [TestMixedHostComponent]});

      const mixedFixture = TestBed.createComponent(TestMixedHostComponent);
      document.body.appendChild(mixedFixture.nativeElement);

      mixedFixture.componentInstance.renderer.processMessages([
        {version: 'v0.9', createSurface: {surfaceId: 's-direct', catalogId: 'mixed-catalog'}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's-direct',
            components: [{id: 'root', component: 'PlainHosted', text: 'Direct'}],
          },
        },
        {version: 'v0.9', createSurface: {surfaceId: 's-nested', catalogId: 'mixed-catalog'}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's-nested',
            components: [
              {id: 'root', component: 'Column', children: ['leaf']},
              {id: 'leaf', component: 'PlainHosted', text: 'Nested'},
            ],
          },
        },
      ]);

      flush(mixedFixture);
      await settle();
      flush(mixedFixture);

      const directSurface = mixedFixture.nativeElement.querySelector(
        '.direct-surface',
      ) as HTMLElement;
      const nestedSurface = mixedFixture.nativeElement.querySelector(
        '.nested-surface',
      ) as HTMLElement;

      expect(mixedFixture.debugElement.query(By.directive(PlainHostedComponent))).toBeTruthy();
      expect(directSurface.querySelector('a2ui-ng-plainhosted')).toBeNull();
      expect(directSurface.querySelector('test-plain-hosted .plain-hosted')?.textContent).toBe(
        'Direct',
      );
      expect(
        nestedSurface.querySelector('a2ui-ng-plainhosted > test-plain-hosted .plain-hosted')
          ?.textContent,
      ).toBe('Nested');

      mixedFixture.destroy();
      mixedFixture.nativeElement.remove();
    });

    it('should render basic catalog components as universal Web Components', async () => {
      const textCatalog = useCatalog([A2uiText]);
      surface.componentsModel.addComponent(
        new ComponentModel('root', 'Text', {text: 'Hi'}, textCatalog),
      );
      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', 'root');
      testFixture.componentRef.setInput('surfaceId', 'surf1');
      testFixture.detectChanges();
      await settle();

      expect(testFixture.nativeElement.querySelector(A2uiText.tagName)).toBeTruthy();
      expect(testFixture.nativeElement.querySelector('a2ui-ng-testtype')).toBeFalsy();
      testFixture.destroy();
    });

    it('clears data-a2ui-empty when a universal Web Component mounts and restores it on reset', async () => {
      const textCatalog = useCatalog([A2uiText]);
      const consoleErrorSpy = spyOn(console, 'error');
      const consoleWarnSpy = spyOn(console, 'warn');

      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', 'root');
      testFixture.componentRef.setInput('surfaceId', 'surf1');
      testFixture.detectChanges();

      // Before the component exists in the surface, the host is marked empty.
      expect(testFixture.nativeElement.getAttribute('data-a2ui-empty')).toBe('');
      expect(consoleWarnSpy).toHaveBeenCalled();

      // Mounting a universal Web Component clears data-a2ui-empty.
      surface.componentsModel.addComponent(
        new ComponentModel('root', 'Text', {text: 'Visible'}, textCatalog),
      );
      flush(testFixture);
      await settle();
      flush(testFixture);

      expect(testFixture.nativeElement.querySelector(A2uiText.tagName)).toBeTruthy();
      expect(testFixture.nativeElement.getAttribute('data-a2ui-empty')).toBeNull();

      // Replacing with an unknown component resets the host and restores data-a2ui-empty.
      surface.componentsModel.removeComponent('root');
      surface.componentsModel.addComponent(new ComponentModel('root', 'Missing', {}, textCatalog));
      flush(testFixture);

      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(testFixture.nativeElement.querySelector(A2uiText.tagName)).toBeNull();
      expect(testFixture.nativeElement.getAttribute('data-a2ui-empty')).toBe('');
      testFixture.destroy();
    });

    it('should render an Angular component override even when created from a WebComponentImplementation API', () => {
      const overrideImpl = createComponentImplementation(
        A2uiText,
        TestChildComponent as unknown as Type<CatalogComponentInstance>,
      );
      const textCatalog = useCatalog([overrideImpl]);
      surface.componentsModel.addComponent(
        new ComponentModel('root', 'Text', {text: 'Hi'}, textCatalog),
      );
      const testFixture = TestBed.createComponent(ComponentHostComponent);
      testFixture.componentRef.setInput('componentKey', 'root');
      testFixture.componentRef.setInput('surfaceId', 'surf1');
      testFixture.detectChanges();

      expect(testFixture.debugElement.query(By.directive(TestChildComponent))).toBeTruthy();
      expect(testFixture.nativeElement.querySelector(A2uiText.tagName)).toBeNull();
      testFixture.destroy();
    });

    it('renders plain-object Angular overrides spreading a universal entry both directly and inside universal containers', async () => {
      @Component({
        selector: 'test-spread-text-override',
        template: '<span class="spread-override">{{ props()?.text?.value() }}</span>',
      })
      class SpreadTextOverrideComponent extends CatalogComponent<typeof A2uiText> {}

      const overrideCatalog = new AngularCatalog('spread-override-catalog', '0.9', [
        A2uiColumn,
        {...A2uiText, component: SpreadTextOverrideComponent},
      ]);

      @Component({
        selector: 'test-spread-override-host',
        imports: [SurfaceComponent],
        providers: [
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [overrideCatalog]},
          },
          A2uiRendererService,
        ],
        template:
          '<a2ui-surface class="direct-surface" surfaceId="s-spread-direct" />' +
          '<a2ui-surface class="nested-surface" surfaceId="s-spread-nested" />',
      })
      class TestSpreadOverrideHostComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({imports: [TestSpreadOverrideHostComponent]});

      const hostFixture = TestBed.createComponent(TestSpreadOverrideHostComponent);
      document.body.appendChild(hostFixture.nativeElement);

      hostFixture.componentInstance.renderer.processMessages([
        {
          version: 'v0.9',
          createSurface: {surfaceId: 's-spread-direct', catalogId: 'spread-override-catalog'},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's-spread-direct',
            components: [{id: 'root', component: 'Text', text: 'Direct override'}],
          },
        },
        {
          version: 'v0.9',
          createSurface: {surfaceId: 's-spread-nested', catalogId: 'spread-override-catalog'},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's-spread-nested',
            components: [
              {id: 'root', component: 'Column', children: ['leaf']},
              {id: 'leaf', component: 'Text', text: 'Nested override'},
            ],
          },
        },
      ]);

      flush(hostFixture);
      await settle();
      flush(hostFixture);

      const directSurface = hostFixture.nativeElement.querySelector(
        '.direct-surface',
      ) as HTMLElement;
      const nestedSurface = hostFixture.nativeElement.querySelector(
        '.nested-surface',
      ) as HTMLElement;

      expect(directSurface.querySelector(A2uiText.tagName)).toBeNull();
      expect(
        directSurface.querySelector('test-spread-text-override .spread-override')?.textContent,
      ).toBe('Direct override');

      expect(nestedSurface.querySelector(A2uiText.tagName)).toBeNull();
      expect(
        nestedSurface.querySelector('test-spread-text-override .spread-override')?.textContent,
      ).toBe('Nested override');

      hostFixture.destroy();
      hostFixture.nativeElement.remove();
    });

    it('renders plain object-literal Angular components inside universal containers and isolates multi-instance injectors', async () => {
      const BUBBLE_LABEL = new InjectionToken<string>('BUBBLE_LABEL');

      @Component({
        selector: 'test-plain-custom-leaf',
        template: '<span class="plain-leaf">{{ bubbleLabel }}:{{ props()?.text?.value() }}</span>',
      })
      class PlainCustomLeafComponent extends CatalogComponent<typeof TestTypeApi> {
        readonly bubbleLabel = inject(BUBBLE_LABEL);
      }

      const compositeCatalog = new AngularCatalog('composite-catalog', '0.9', [
        A2uiColumn,
        {
          ...TestTypeApi,
          component: PlainCustomLeafComponent,
        },
      ]);

      @Component({
        selector: 'test-bubble-host-a',
        imports: [SurfaceComponent],
        providers: [
          {provide: BUBBLE_LABEL, useValue: 'bubble-1'},
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [compositeCatalog]},
          },
          A2uiRendererService,
        ],
        template: '<a2ui-surface surfaceId="s1" />',
      })
      class TestBubbleHostAComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      @Component({
        selector: 'test-bubble-host-b',
        imports: [SurfaceComponent],
        providers: [
          {provide: BUBBLE_LABEL, useValue: 'bubble-2'},
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [compositeCatalog]},
          },
          A2uiRendererService,
        ],
        template: '<a2ui-surface surfaceId="s2" />',
      })
      class TestBubbleHostBComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        imports: [TestBubbleHostAComponent, TestBubbleHostBComponent],
      });

      const fixtureA = TestBed.createComponent(TestBubbleHostAComponent);
      const fixtureB = TestBed.createComponent(TestBubbleHostBComponent);
      document.body.appendChild(fixtureA.nativeElement);
      document.body.appendChild(fixtureB.nativeElement);

      fixtureA.componentInstance.renderer.processMessages([
        {version: 'v0.9', createSurface: {surfaceId: 's1', catalogId: 'composite-catalog'}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's1',
            components: [
              {id: 'root', component: 'Column', children: ['leaf-1']},
              {id: 'leaf-1', component: 'TestType', text: 'First'},
            ],
          },
        },
      ]);
      fixtureB.componentInstance.renderer.processMessages([
        {version: 'v0.9', createSurface: {surfaceId: 's2', catalogId: 'composite-catalog'}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's2',
            components: [
              {id: 'root', component: 'Column', children: ['leaf-2']},
              {id: 'leaf-2', component: 'TestType', text: 'Second'},
            ],
          },
        },
      ]);

      flush(fixtureA);
      flush(fixtureB);
      await settle();
      flush(fixtureA);
      flush(fixtureB);

      expect(fixtureA.nativeElement.querySelector('.plain-leaf')?.textContent).toBe(
        'bubble-1:First',
      );
      expect(fixtureB.nativeElement.querySelector('.plain-leaf')?.textContent).toBe(
        'bubble-2:Second',
      );

      // Destroy the second bubble and dynamically append another child to the first bubble.
      fixtureB.destroy();
      fixtureA.componentInstance.renderer.processMessages([
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 's1',
            components: [
              {id: 'root', component: 'Column', children: ['leaf-1', 'leaf-3']},
              {id: 'leaf-3', component: 'TestType', text: 'AfterDestroy'},
            ],
          },
        },
      ]);
      await settle();
      flush(fixtureA);
      await settle();
      flush(fixtureA);

      const leaves = Array.from<HTMLElement>(
        fixtureA.nativeElement.querySelectorAll('.plain-leaf'),
      ).map(el => el.textContent);
      expect(leaves).toEqual(['bubble-1:First', 'bubble-1:AfterDestroy']);
      fixtureA.destroy();
      fixtureA.nativeElement.remove();
      fixtureB.nativeElement.remove();
    });

    it('calls onElementConnected once for root and nested universal elements', async () => {
      const LOG_LABEL = new InjectionToken<string>('LOG_LABEL');
      const connected: string[] = [];
      const onElementConnected = (
        element: HTMLElement,
        context: ComponentContext,
        injector: Injector,
      ) => {
        connected.push(
          `${element.localName}:${context.componentModel.id}:${injector.get(LOG_LABEL)}`,
        );
      };
      const column: AngularCatalogComponent = {
        ...A2uiColumn,
        onElementConnected,
      };
      const text: AngularCatalogComponent = {
        ...A2uiText,
        onElementConnected,
      };
      const hookCatalog = new AngularCatalog('hook-catalog', '0.9', [column, text]);

      @Component({
        selector: 'test-hook-host',
        imports: [SurfaceComponent],
        providers: [
          {provide: LOG_LABEL, useValue: 'host'},
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [hookCatalog]},
          },
          A2uiRendererService,
        ],
        template: '<a2ui-surface surfaceId="hook" />',
      })
      class TestHookHostComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({imports: [TestHookHostComponent]});
      const hookFixture = TestBed.createComponent(TestHookHostComponent);
      document.body.appendChild(hookFixture.nativeElement);

      hookFixture.componentInstance.renderer.processMessages([
        {version: 'v0.9', createSurface: {surfaceId: 'hook', catalogId: 'hook-catalog'}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'hook',
            components: [
              {id: 'root', component: 'Column', children: ['title']},
              {id: 'title', component: 'Text', text: 'Hi'},
            ],
          },
        },
      ]);
      flush(hookFixture);
      await settle();
      flush(hookFixture);

      expect(connected).toEqual([
        `${A2uiColumn.tagName}:root:host`,
        `${A2uiText.tagName}:title:host`,
      ]);
      hookFixture.destroy();
      hookFixture.nativeElement.remove();
    });

    it('calls onElementConnected once when the element sits below nested component hosts', async () => {
      @Component({
        selector: 'test-hook-wrapper',
        imports: [ComponentHostComponent],
        template:
          '<a2ui-v09-component-host [componentKey]="props.child.value()" [surfaceId]="surfaceId!" />',
      })
      class TestHookWrapperComponent {
        @Input() props: any;
        @Input() surfaceId?: string;
        @Input() componentId?: string;
        @Input() dataContextPath?: string;
      }
      const onElementConnected = jasmine.createSpy('onElementConnected');
      const text: AngularCatalogComponent = {
        ...A2uiText,
        onElementConnected,
      };
      const nestedCatalog = new AngularCatalog('nested-hook-catalog', '0.9', [
        createComponentImplementation(
          {name: 'Wrapper', schema: z.object({child: ComponentIdSchema})},
          TestHookWrapperComponent as unknown as Type<CatalogComponentInstance>,
        ),
        text,
      ]);

      @Component({
        selector: 'test-nested-hook-host',
        imports: [SurfaceComponent],
        providers: [
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [nestedCatalog]},
          },
          A2uiRendererService,
        ],
        template: '<a2ui-surface surfaceId="nested-hook" />',
      })
      class TestNestedHookHostComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({imports: [TestNestedHookHostComponent]});
      const nestedFixture = TestBed.createComponent(TestNestedHookHostComponent);
      document.body.appendChild(nestedFixture.nativeElement);

      nestedFixture.componentInstance.renderer.processMessages([
        {
          version: 'v0.9',
          createSurface: {surfaceId: 'nested-hook', catalogId: 'nested-hook-catalog'},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'nested-hook',
            components: [
              {id: 'root', component: 'Wrapper', child: 'title'},
              {id: 'title', component: 'Text', text: 'Hi'},
            ],
          },
        },
      ]);
      flush(nestedFixture);
      await settle();
      flush(nestedFixture);

      const textElement: HTMLElement = nestedFixture.nativeElement.querySelector(A2uiText.tagName);
      const innerHost = textElement.closest('a2ui-v09-component-host');
      expect(innerHost?.parentElement?.closest('a2ui-v09-component-host')).toBeTruthy();
      expect(onElementConnected).toHaveBeenCalledOnceWith(
        textElement,
        jasmine.objectContaining({componentModel: jasmine.objectContaining({id: 'title'})}),
        jasmine.anything(),
      );
      nestedFixture.destroy();
      nestedFixture.nativeElement.remove();
    });

    it('calls onElementConnected once for plain HTMLElement universal elements', async () => {
      class PlainElement extends HTMLElement {}
      const onElementConnected = jasmine.createSpy('onElementConnected');
      const plain: AngularCatalogComponent = {
        name: 'Plain',
        schema: z.object({}),
        tagName: 'test-hook-plain-element',
        element: PlainElement,
        onElementConnected,
      };
      const plainCatalog = new AngularCatalog('plain-hook-catalog', '0.9', [A2uiColumn, plain]);

      @Component({
        selector: 'test-plain-hook-host',
        imports: [SurfaceComponent],
        providers: [
          {
            provide: A2UI_RENDERER_CONFIG,
            useValue: {catalogs: [plainCatalog]},
          },
          A2uiRendererService,
        ],
        template: '<a2ui-surface surfaceId="plain-root" /><a2ui-surface surfaceId="plain-child" />',
      })
      class TestPlainHookHostComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({imports: [TestPlainHookHostComponent]});
      const plainFixture = TestBed.createComponent(TestPlainHookHostComponent);
      document.body.appendChild(plainFixture.nativeElement);

      plainFixture.componentInstance.renderer.processMessages([
        {
          version: 'v0.9',
          createSurface: {surfaceId: 'plain-root', catalogId: 'plain-hook-catalog'},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'plain-root',
            components: [{id: 'root', component: 'Plain'}],
          },
        },
        {
          version: 'v0.9',
          createSurface: {surfaceId: 'plain-child', catalogId: 'plain-hook-catalog'},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'plain-child',
            components: [
              {id: 'root', component: 'Column', children: ['leaf']},
              {id: 'leaf', component: 'Plain'},
            ],
          },
        },
      ]);
      flush(plainFixture);
      await settle();
      flush(plainFixture);
      await settle();

      const [rootElement, childElement] = Array.from(
        plainFixture.nativeElement.querySelectorAll('test-hook-plain-element'),
      ) as HTMLElement[];
      expect(rootElement.parentElement?.localName).toBe('a2ui-v09-component-host');
      expect(childElement.closest(A2uiColumn.tagName)).toBeTruthy();
      expect(onElementConnected.calls.allArgs()).toEqual([
        [
          rootElement,
          jasmine.objectContaining({componentModel: jasmine.objectContaining({id: 'root'})}),
          jasmine.anything(),
        ],
        [
          childElement,
          jasmine.objectContaining({componentModel: jasmine.objectContaining({id: 'leaf'})}),
          jasmine.anything(),
        ],
      ]);
      plainFixture.destroy();
      plainFixture.nativeElement.remove();
    });

    it('passes the dispatching element to onElementConnected when the event crosses a shadow root', () => {
      const onElementConnected = jasmine.createSpy('onElementConnected');
      const hookedCatalog = new AngularCatalog('shadow-hook-catalog', '0.9', [
        {
          ...createComponentImplementation(
            TestTypeApi,
            TestChildComponent as unknown as Type<CatalogComponentInstance>,
          ),
          onElementConnected,
        },
      ]);
      const context = {
        componentModel: new ComponentModel('inner', 'TestType', {}, hookedCatalog),
      } as unknown as ComponentContext;
      const shadowHost = document.createElement('div');
      const inner = Object.assign(document.createElement('span'), {context});
      shadowHost.attachShadow({mode: 'open'}).appendChild(inner);
      fixture.nativeElement.appendChild(shadowHost);

      inner.dispatchEvent(
        new CustomEvent(A2UI_ELEMENT_CONNECTED_EVENT, {bubbles: true, composed: true}),
      );

      expect(onElementConnected).toHaveBeenCalledOnceWith(inner, context, jasmine.anything());
    });
  });

  describe('Per-surface MarkdownRenderer context', () => {
    let activeFixture: ComponentFixture<unknown> | undefined;

    afterEach(() => {
      activeFixture?.destroy();
      activeFixture?.nativeElement.remove();
      activeFixture = undefined;
      setMarkdownRenderer(undefined);
    });

    async function settleTextElements(container: HTMLElement): Promise<void> {
      for (let i = 0; i < 4; i++) {
        await settle();
        const elements = Array.from(container.querySelectorAll('*'));
        for (const el of elements) {
          const litEl = el as unknown as {updateComplete?: Promise<boolean>};
          if (litEl.updateComplete) {
            await litEl.updateComplete;
          }
        }
      }
      await settle();
    }

    it('renders concurrent surfaces with distinct MarkdownRenderer providers independently without overwriting global setMarkdownRenderer', async () => {
      const globalRenderer = jasmine
        .createSpy('globalRenderer')
        .and.callFake(async (text: string) => `<code>${text}</code>`);
      const rendererA = jasmine
        .createSpy('rendererA')
        .and.callFake(async (text: string) => `<em>${text}</em>`);
      const rendererB = jasmine
        .createSpy('rendererB')
        .and.callFake(async (text: string) => `<strong>${text}</strong>`);

      setMarkdownRenderer(globalRenderer);

      const mdCatalog = new AngularCatalog('md-catalog', '0.9', [A2uiColumn, A2uiText]);

      @Component({
        selector: 'test-md-panel-a',
        imports: [SurfaceComponent],
        providers: [provideMarkdownRenderer(rendererA)],
        template: '<a2ui-surface surfaceId="surf-a" />',
      })
      class PanelAComponent {}

      @Component({
        selector: 'test-md-panel-b',
        imports: [SurfaceComponent],
        providers: [provideMarkdownRenderer(rendererB)],
        template: '<a2ui-surface surfaceId="surf-b" />',
      })
      class PanelBComponent {}

      @Component({
        selector: 'test-md-panel-global',
        imports: [SurfaceComponent],
        template: '<a2ui-surface surfaceId="surf-global" />',
      })
      class PanelGlobalComponent {}

      @Component({
        selector: 'test-md-multi-surface-host',
        imports: [PanelAComponent, PanelBComponent, PanelGlobalComponent],
        providers: [
          {provide: A2UI_RENDERER_CONFIG, useValue: {catalogs: [mdCatalog]}},
          A2uiRendererService,
        ],
        template:
          '<test-md-panel-a class="panel-a" />' +
          '<test-md-panel-b class="panel-b" />' +
          '<test-md-panel-global class="panel-global" />',
      })
      class MultiSurfaceHostComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({imports: [MultiSurfaceHostComponent]});

      const hostFixture = TestBed.createComponent(MultiSurfaceHostComponent);
      activeFixture = hostFixture;
      document.body.appendChild(hostFixture.nativeElement);

      hostFixture.componentInstance.renderer.processMessages([
        {version: 'v0.9', createSurface: {surfaceId: 'surf-a', catalogId: 'md-catalog'}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'surf-a',
            components: [
              {id: 'root', component: 'Column', children: ['t-a']},
              {id: 't-a', component: 'Text', text: 'Alpha text', variant: 'body'},
            ],
          },
        },
        {version: 'v0.9', createSurface: {surfaceId: 'surf-b', catalogId: 'md-catalog'}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'surf-b',
            components: [
              {id: 'root', component: 'Column', children: ['t-b']},
              {id: 't-b', component: 'Text', text: 'Beta text', variant: 'body'},
            ],
          },
        },
        {version: 'v0.9', createSurface: {surfaceId: 'surf-global', catalogId: 'md-catalog'}},
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'surf-global',
            components: [{id: 'root', component: 'Text', text: 'Global text', variant: 'body'}],
          },
        },
      ]);

      flush(hostFixture);
      await settleTextElements(hostFixture.nativeElement);
      flush(hostFixture);

      const panelA = hostFixture.nativeElement.querySelector('.panel-a') as HTMLElement;
      const panelB = hostFixture.nativeElement.querySelector('.panel-b') as HTMLElement;
      const panelGlobal = hostFixture.nativeElement.querySelector('.panel-global') as HTMLElement;

      expect(panelA.querySelector('em')?.textContent).toBe('Alpha text');
      expect(panelA.querySelector('strong')).toBeNull();
      expect(panelA.querySelector('code')).toBeNull();

      expect(panelB.querySelector('strong')?.textContent).toBe('Beta text');
      expect(panelB.querySelector('em')).toBeNull();
      expect(panelB.querySelector('code')).toBeNull();

      expect(panelGlobal.querySelector('code')?.textContent).toBe('Global text');
      expect(panelGlobal.querySelector('em')).toBeNull();
      expect(panelGlobal.querySelector('strong')).toBeNull();

      expect(rendererA).toHaveBeenCalledWith(
        'Alpha text',
        jasmine.objectContaining({sanitizeUrl: jasmine.any(Function)}),
      );
      expect(rendererB).toHaveBeenCalledWith(
        'Beta text',
        jasmine.objectContaining({sanitizeUrl: jasmine.any(Function)}),
      );
      expect(globalRenderer).toHaveBeenCalledWith(
        'Global text',
        jasmine.objectContaining({sanitizeUrl: jasmine.any(Function)}),
      );
      expect(getMarkdownRenderer()).toBe(globalRenderer);
    });

    it('lets a nested component subtree override an ancestor MarkdownRenderer without blocking unrelated context requests', async () => {
      const outerRenderer = jasmine
        .createSpy('outerRenderer')
        .and.callFake(async (text: string) => `<em>${text}</em>`);
      const innerRenderer = jasmine
        .createSpy('innerRenderer')
        .and.callFake(async (text: string) => `<strong>${text}</strong>`);

      @Component({
        selector: 'test-inner-md-wrapper',
        imports: [ComponentHostComponent],
        providers: [provideMarkdownRenderer(innerRenderer)],
        template:
          '<a2ui-v09-component-host [componentKey]="props().child.value()" [surfaceId]="surfaceId()" />',
      })
      class InnerMdWrapperComponent extends CatalogComponent<
        ComponentApi<z.ZodObject<{child: typeof ComponentIdSchema}>>
      > {}

      const nestedCatalog = new AngularCatalog('nested-md-catalog', '0.9', [
        A2uiColumn,
        A2uiText,
        createComponentImplementation(
          {name: 'InnerWrapper', schema: z.object({child: ComponentIdSchema})},
          InnerMdWrapperComponent,
        ),
      ]);

      @Component({
        selector: 'test-nested-md-host',
        imports: [SurfaceComponent],
        providers: [
          {provide: A2UI_RENDERER_CONFIG, useValue: {catalogs: [nestedCatalog]}},
          A2uiRendererService,
          provideMarkdownRenderer(outerRenderer),
        ],
        template: '<a2ui-surface surfaceId="surf-nested-md" />',
      })
      class NestedMdHostComponent {
        readonly renderer = inject(A2uiRendererService);
      }

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({imports: [NestedMdHostComponent]});

      const nestedFixture = TestBed.createComponent(NestedMdHostComponent);
      activeFixture = nestedFixture;
      document.body.appendChild(nestedFixture.nativeElement);

      nestedFixture.componentInstance.renderer.processMessages([
        {
          version: 'v0.9',
          createSurface: {surfaceId: 'surf-nested-md', catalogId: 'nested-md-catalog'},
        },
        {
          version: 'v0.9',
          updateComponents: {
            surfaceId: 'surf-nested-md',
            components: [
              {id: 'root', component: 'Column', children: ['outer-text', 'wrapper']},
              {id: 'outer-text', component: 'Text', text: 'Outer copy', variant: 'body'},
              {id: 'wrapper', component: 'InnerWrapper', child: 'inner-text'},
              {id: 'inner-text', component: 'Text', text: 'Inner copy', variant: 'body'},
            ],
          },
        },
      ]);

      flush(nestedFixture);
      await settleTextElements(nestedFixture.nativeElement);
      flush(nestedFixture);

      expect(nestedFixture.nativeElement.querySelectorAll('em').length).toBe(1);
      expect(nestedFixture.nativeElement.querySelector('em')?.textContent).toBe('Outer copy');
      expect(nestedFixture.nativeElement.querySelectorAll('strong').length).toBe(1);
      expect(nestedFixture.nativeElement.querySelector('strong')?.textContent).toBe('Inner copy');

      // Unrelated context-request events continue bubbling past ComponentHostComponent.
      const otherContext = Symbol('OtherContext');
      const otherReceived = jasmine.createSpy('otherReceived');
      nestedFixture.nativeElement.addEventListener('context-request', (event: Event) => {
        const req = event as Event & {context?: unknown; callback?: (value: unknown) => void};
        if (req.context === otherContext && req.callback) {
          req.callback('other-value');
        }
      });
      const hostEl = nestedFixture.nativeElement.querySelector(
        'a2ui-v09-component-host',
      ) as HTMLElement;
      const otherEvent = Object.assign(
        new Event('context-request', {bubbles: true, composed: true}),
        {context: otherContext, callback: otherReceived},
      );
      hostEl.dispatchEvent(otherEvent);
      expect(otherReceived).toHaveBeenCalledOnceWith('other-value');
    });
  });
});
