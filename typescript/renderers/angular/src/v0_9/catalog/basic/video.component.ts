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

import {Component, computed, ChangeDetectionStrategy} from '@angular/core';
import {BasicCatalogComponent} from './basic-catalog-component';
import {VideoApi} from '@a2ui/web_core/v0_9/basic_catalog';
import {AccessibilityTargetDirective, BoundProperty} from '@a2ui/angular';
import {BASIC_CATALOG_URL_PROPERTIES, scrapeComponentBehavior} from '@a2ui/web_core';

/**
 * Angular implementation of the A2UI Video component (v0.9).
 *
 * Renders a video player with standard controls.
 *
 * Supported CSS variables:
 * - `--a2ui-video-border-radius`: Controls the border radius of the video element.
 */
@Component({
  selector: 'a2ui-v09-video',
  standalone: true,
  imports: [AccessibilityTargetDirective],
  template: `
    <div class="a2ui-video-container">
      <video
        a2uiAccessibilityTarget
        [attr.src]="url() || null"
        [attr.poster]="posterUrl()"
        controls
        class="a2ui-video"
      >
        Your browser does not support the video tag.
      </video>
    </div>
  `,
  styles: [
    `
      .a2ui-video-container {
        width: 100%;
        max-width: 100%;
      }
      .a2ui-video {
        width: 100%;
        height: auto;
        display: block;
        border-radius: var(--a2ui-video-border-radius, 0);
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VideoComponent extends BasicCatalogComponent<typeof VideoApi> {
  readonly url = computed(() => this.checkedMediaUrl(this.props()['url']?.value()));
  readonly posterUrl = computed(() => {
    const p = this.props() as unknown as Record<string, BoundProperty<string | undefined>>;
    const rawPosterUrl = p['posterUrl']?.value();
    const surface = this.surface();
    const componentId = this.optionalComponentId();
    if (typeof rawPosterUrl === 'string' && rawPosterUrl) {
      const checked = this.isBoundUrlProperty('posterUrl')
        ? this.checkedMediaUrl(rawPosterUrl)
        : surface?.sanitizeUrl(rawPosterUrl, 'media', {
            componentType: 'Video',
            componentId,
            propertyName: 'posterUrl',
          });
      if (checked) return checked;
    }
    const poster = p['poster']?.value();
    if (typeof poster !== 'string' || !poster) return null;
    return (
      surface?.sanitizeUrl(poster, 'media', {
        componentType: 'Video',
        componentId,
        propertyName: 'poster',
      }) ?? null
    );
  });

  private isBoundUrlProperty(propertyName: string): boolean {
    const surface = this.surface();
    const componentId = this.optionalComponentId();
    const model = componentId ? surface?.componentsModel.get(componentId) : undefined;
    const catalog = model?.catalog;
    if (!surface || !model || !catalog) return false;
    const hasMapEntry = (map: typeof BASIC_CATALOG_URL_PROPERTIES | undefined) =>
      Boolean(
        map &&
        Object.hasOwn(map, catalog.id) &&
        Object.hasOwn(map[catalog.id], model.type) &&
        Object.hasOwn(map[catalog.id][model.type], propertyName),
      );
    if (
      hasMapEntry(surface.urlSecurityPolicy?.urlProperties) ||
      hasMapEntry(BASIC_CATALOG_URL_PROPERTIES)
    ) {
      return true;
    }
    const schema = catalog.components.get(model.type)?.schema;
    const behavior = schema ? scrapeComponentBehavior(schema) : undefined;
    const node =
      behavior?.type === 'OBJECT' && Object.hasOwn(behavior.shape, propertyName)
        ? behavior.shape[propertyName]
        : undefined;
    return Boolean(
      node &&
      (node.type === 'DYNAMIC' || node.type === 'STATIC' || node.type === 'ARRAY') &&
      node.urlContext !== undefined,
    );
  }
}
