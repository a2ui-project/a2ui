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

import {ComponentFixture, TestBed} from '@angular/core/testing';
import {VideoComponent} from './video.component';
import {A2uiRendererService} from '@a2ui/angular';
import {ComponentBinder} from '@a2ui/angular';
import {setComponentProps, createBoundProperty, ComponentToProps} from '@a2ui/angular/testing';

describe('VideoComponent', () => {
  let component: VideoComponent;
  let fixture: ComponentFixture<VideoComponent>;
  let defaultProps: ComponentToProps<VideoComponent>;

  beforeEach(async () => {
    const mockRendererService = {
      surfaceGroup: {
        getSurface: jasmine.createSpy('getSurface').and.returnValue({
          componentsModel: new Map(),
          catalog: {
            id: 'mock-catalog',
            components: new Map(),
          },
          sanitizeUrl: (url: string) => (/^https?:\/\//.test(url) ? url : undefined),
        }),
      },
    };
    const mockBinder = jasmine.createSpyObj('ComponentBinder', ['bind']);

    await TestBed.configureTestingModule({
      imports: [VideoComponent],
      providers: [
        {provide: A2uiRendererService, useValue: mockRendererService},
        {provide: ComponentBinder, useValue: mockBinder},
      ],
    }).compileComponents();
  });

  beforeEach(() => {
    fixture = TestBed.createComponent(VideoComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('surfaceId', 'test-surface');
    fixture.componentRef.setInput('dataContextPath', '/');

    defaultProps = {
      url: createBoundProperty('https://example.com/video.mp4'),
    };
    setComponentProps(fixture, defaultProps);
  });

  it('should create', () => {
    fixture.detectChanges();
    expect(component).toBeTruthy();
  });

  it('should render video with url', () => {
    fixture.detectChanges();
    const video = fixture.nativeElement.querySelector('video') as HTMLVideoElement;
    expect(video.src).toBeTruthy();
  });

  it('should handle missing props', () => {
    setComponentProps(fixture, {} as ComponentToProps<VideoComponent>);
    fixture.detectChanges();
    const video = fixture.nativeElement.querySelector('video') as HTMLVideoElement;
    expect(video.getAttribute('src')).toBeFalsy();
  });

  it('should bind poster attribute from posterUrl', () => {
    setComponentProps(fixture, {
      ...defaultProps,
      posterUrl: createBoundProperty('https://example.com/poster.jpg'),
    } as any);
    fixture.detectChanges();
    const video = fixture.nativeElement.querySelector('video') as HTMLVideoElement;
    expect(video.getAttribute('poster')).toBe('https://example.com/poster.jpg');
  });

  it('should drop blocked video and poster URLs', () => {
    setComponentProps(fixture, {
      url: createBoundProperty('javascript:alert(1)'),
      posterUrl: createBoundProperty('javascript:alert(2)'),
      poster: createBoundProperty('data:image/svg+xml,<svg/>'),
    } as any);
    fixture.detectChanges();
    const video = fixture.nativeElement.querySelector('video') as HTMLVideoElement;
    expect(video.getAttribute('src')).toBeNull();
    expect(video.getAttribute('poster')).toBeNull();
  });
});
