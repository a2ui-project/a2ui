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

import {
  ChangeDetectionStrategy,
  Component,
  createComponent,
  EnvironmentInjector,
  input,
  Input,
  type Provider,
  Type,
} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';
import {SurfaceComponent} from './surface.component';
import {ComponentHostComponent} from './component-host.component';
import {By} from '@angular/platform-browser';
import {A2uiRendererService} from './a2ui-renderer.service';
import {SurfaceNodeResolver} from './surface-node-resolver.service';
import {initializeAngularReactivity} from './reactivity';
import {CatalogComponentInstance} from './catalog_component_instance';
import {AngularCatalog, createComponentImplementation} from '../catalog/types';
import {MessageProcessor as MessageProcessorV08, Surface as SurfaceV08} from '../v0_8';
import {ComponentModel, SurfaceModel} from '@a2ui/web_core';
import {DynamicStringSchema} from '@a2ui/web_core/v0_9';
import {z} from 'zod';

@Component({
  selector: 'test-text',
  template: '<div>{{props?.["text"]?.value()}}</div>',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TestTextComponent {
  @Input() props: any;
  @Input() surfaceId?: string;
  @Input() componentId?: string;
  @Input() dataContextPath?: string;
}

describe('SurfaceComponent', () => {
  let component: SurfaceComponent;
  let fixture: ComponentFixture<SurfaceComponent>;
  let mockRendererService: any;
  let surface: SurfaceModel<any>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SurfaceComponent],
      providers: [{provide: A2uiRendererService, useFactory: () => mockRendererService}],
    }).compileComponents();
    initializeAngularReactivity(TestBed.inject(EnvironmentInjector));

    const catalog = new AngularCatalog('test-catalog', '0.9', [
      createComponentImplementation(
        {name: 'Text', schema: z.object({text: DynamicStringSchema})},
        TestTextComponent as unknown as Type<CatalogComponentInstance>,
      ),
    ]);
    surface = new SurfaceModel('test-surface', catalog);
    surface.componentsModel.addComponent(
      new ComponentModel('root', 'Text', {text: 'Hello'}, catalog),
    );

    mockRendererService = {
      surfaceGroup: {
        getSurface: jasmine.createSpy('getSurface').and.returnValue(surface),
      },
    };

    fixture = TestBed.createComponent(SurfaceComponent);
    component = fixture.componentInstance;
  });

  it('should create', () => {
    fixture.componentRef.setInput('surfaceId', 'test-surface');
    fixture.detectChanges();
    expect(component).toBeTruthy();
  });

  it('should render component-host with correct inputs', () => {
    fixture.componentRef.setInput('surfaceId', 'test-surface');
    fixture.componentRef.setInput('dataContextPath', '/custom/path');
    fixture.detectChanges();

    const host = fixture.debugElement.query(By.directive(ComponentHostComponent));
    expect(host).toBeTruthy();
    expect(host.componentInstance.surfaceId()).toBe('test-surface');
    expect(host.componentInstance.componentKey()).toEqual({id: 'root', basePath: '/custom/path'});
  });

  it('should use default dataContextPath of "/"', () => {
    fixture.componentRef.setInput('surfaceId', 'test-surface');
    fixture.detectChanges();

    const host = fixture.debugElement.query(By.directive(ComponentHostComponent));
    expect(host.componentInstance.componentKey()).toEqual({id: 'root', basePath: '/'});
  });

  it('should render the root node through the surface-owned NodeResolver', () => {
    fixture.componentRef.setInput('surfaceId', 'test-surface');
    fixture.detectChanges();

    const host = fixture.debugElement.query(By.directive(ComponentHostComponent));
    const resolver = host.injector.get(SurfaceNodeResolver);
    expect(resolver).toBeTruthy();
    expect(resolver.resolverFor(surface)).toBe(resolver.resolverFor(surface));
    expect(fixture.nativeElement.textContent).toContain('Hello');
  });

  it('should dispose the previous NodeResolver when swapping surface models', () => {
    const catalog = surface.defaultCatalog!;
    const secondSurface = new SurfaceModel('second-surface', catalog);
    secondSurface.componentsModel.addComponent(
      new ComponentModel('root', 'Text', {text: 'Second Surface'}, catalog),
    );
    mockRendererService.surfaceGroup.getSurface.and.callFake((id: string) =>
      id === 'second-surface' ? secondSurface : surface,
    );

    const preMountListeners = (
      surface.componentsModel.onCreated as unknown as {listeners: Set<unknown>}
    ).listeners.size;

    fixture.componentRef.setInput('surfaceId', 'test-surface');
    fixture.detectChanges();

    expect(
      (surface.componentsModel.onCreated as unknown as {listeners: Set<unknown>}).listeners.size,
    ).toBeGreaterThan(preMountListeners);
    expect(fixture.nativeElement.textContent).toContain('Hello');

    fixture.componentRef.setInput('surfaceId', 'second-surface');
    fixture.detectChanges();

    expect(
      (surface.componentsModel.onCreated as unknown as {listeners: Set<unknown>}).listeners.size,
    ).toBe(preMountListeners);
    expect(fixture.nativeElement.textContent).not.toContain('Hello');
    expect(fixture.nativeElement.textContent).toContain('Second Surface');
  });

  async function mountHost<T>(
    hostType: Type<T>,
    extraProviders: Provider[] = [],
  ): Promise<ComponentFixture<T>> {
    // Discard the uninitialized SurfaceComponent fixture from beforeEach before configuring a host.
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [hostType],
      providers: [{provide: A2uiRendererService, useValue: mockRendererService}, ...extraProviders],
    }).compileComponents();
    initializeAngularReactivity(TestBed.inject(EnvironmentInjector));

    const hostFixture = TestBed.createComponent(hostType);
    hostFixture.detectChanges();
    return hostFixture;
  }

  it('should mount with the <a2ui-surface> selector', async () => {
    @Component({
      imports: [SurfaceComponent],
      template: '<a2ui-surface [surfaceId]="surfaceId" />',
      standalone: true,
      changeDetection: ChangeDetectionStrategy.OnPush,
    })
    class Host {
      surfaceId = 'test-surface';
    }

    const hostFixture = await mountHost(Host);
    const surfaceEl: HTMLElement | null = hostFixture.nativeElement.querySelector('a2ui-surface');
    expect(surfaceEl).toBeTruthy();
    expect(surfaceEl?.textContent).toContain('Hello');
    expect(hostFixture.debugElement.query(By.directive(SurfaceComponent))).toBeTruthy();
  });

  it('should mount with the deprecated <a2ui-v09-surface> selector alias', async () => {
    @Component({
      imports: [SurfaceComponent],
      template: '<a2ui-v09-surface [surfaceId]="surfaceId" />',
      standalone: true,
      changeDetection: ChangeDetectionStrategy.OnPush,
    })
    class Host {
      surfaceId = 'test-surface';
    }

    const hostFixture = await mountHost(Host);
    const surfaceEl: HTMLElement | null =
      hostFixture.nativeElement.querySelector('a2ui-v09-surface');
    expect(surfaceEl).toBeTruthy();
    expect(surfaceEl?.textContent).toContain('Hello');
    expect(hostFixture.debugElement.query(By.directive(SurfaceComponent))).toBeTruthy();
  });

  it('should infer an a2ui-surface host element when created with createComponent', () => {
    const ref = createComponent(SurfaceComponent, {
      environmentInjector: TestBed.inject(EnvironmentInjector),
    });
    try {
      ref.setInput('surfaceId', 'test-surface');
      ref.changeDetectorRef.detectChanges();

      const hostEl = ref.location.nativeElement as HTMLElement;
      expect(hostEl.localName).toBe('a2ui-surface');
      expect(hostEl.textContent).toContain('Hello');
    } finally {
      ref.destroy();
    }
  });

  it('should coexist with the deprecated v0.8 Surface via a standalone wrapper', async () => {
    @Component({
      selector: 'test-v08-surface-wrapper',
      imports: [SurfaceV08],
      template: '<a2ui-surface [surfaceId]="surfaceId()" />',
      standalone: true,
      changeDetection: ChangeDetectionStrategy.OnPush,
    })
    class SurfaceV08Wrapper {
      readonly surfaceId = input.required<string>();
    }

    @Component({
      imports: [SurfaceComponent, SurfaceV08Wrapper],
      template: `
        <a2ui-surface surfaceId="test-surface" />
        <test-v08-surface-wrapper surfaceId="v08-surface" />
      `,
      standalone: true,
      changeDetection: ChangeDetectionStrategy.OnPush,
    })
    class CoexistenceHost {}

    const mockProcessorV08 = jasmine.createSpyObj<MessageProcessorV08>('MessageProcessor', [
      'getSurfaces',
      'version',
    ]);
    mockProcessorV08.getSurfaces.and.returnValue(new Map());

    const hostFixture = await mountHost(CoexistenceHost, [
      {provide: MessageProcessorV08, useValue: mockProcessorV08},
    ]);

    const surfaceDebug = hostFixture.debugElement.query(By.directive(SurfaceComponent));
    expect(surfaceDebug).toBeTruthy();
    expect(surfaceDebug.componentInstance.surfaceId()).toBe('test-surface');
    expect((surfaceDebug.nativeElement as HTMLElement).localName).toBe('a2ui-surface');
    expect((surfaceDebug.nativeElement as HTMLElement).textContent).toContain('Hello');

    const v08Debug = hostFixture.debugElement.query(By.directive(SurfaceV08));
    expect(v08Debug).toBeTruthy();
    expect(v08Debug.componentInstance.surfaceId()).toBe('v08-surface');
    expect((v08Debug.nativeElement as HTMLElement).localName).toBe('a2ui-surface');
    expect(mockProcessorV08.getSurfaces).toHaveBeenCalled();
  });
});
