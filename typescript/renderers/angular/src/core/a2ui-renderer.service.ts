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
  Injectable,
  OnDestroy,
  InjectionToken,
  inject,
  EnvironmentInjector,
  EnvironmentProviders,
  Injector,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
} from '@angular/core';
import {
  ActionListener,
  CallOptions,
  CapabilitiesOptions,
  ExecutionContext,
  MessageProcessor,
  MessageProcessorOptions,
  ProcessableMessagePayload,
  ProtocolVersion,
  RendererCapabilities,
  RendererErrorMessage,
  SurfaceGroupModel,
} from '@a2ui/web_core';
import {AngularCatalog, type AngularCatalogComponent} from '../catalog/types';
import {
  clearDefaultUniversalInjector,
  registerSurfaceGroupInjector,
  setDefaultUniversalInjector,
} from '../catalog/angular_wc_host';
import {initializeAngularReactivity} from './reactivity';

/**
 * Configuration for the A2UI renderer.
 */
export interface RendererConfiguration {
  /** The catalogs containing the available components and functions. */
  catalogs: AngularCatalog[];
  /**
   * Optional handler for actions dispatched from any surface.
   *
   * When `processorOptions.unifiedOutbound` is true, `MessageProcessor` routes
   * surface actions and processing errors as wire envelopes to
   * `processorOptions.outboundListener`. `actionHandler` is still invoked for
   * every action, so use it for local side effects only to avoid sending
   * actions to the agent twice.
   */
  actionHandler?: ActionListener;
  /**
   * Optional configuration options for the underlying MessageProcessor,
   * including `outboundListener` and `unifiedOutbound`.
   */
  processorOptions?: MessageProcessorOptions;
}

/**
 * Injection token for the A2UI renderer configuration.
 */
export const A2UI_RENDERER_CONFIG = new InjectionToken<RendererConfiguration>(
  'A2UI_RENDERER_CONFIG',
);

/**
 * Provides the A2UI renderer configuration.
 *
 * @param configOrFactory The configuration or a factory function that returns the configuration.
 * @return The providers for the A2UI renderer.
 */
export function provideA2Ui(
  configOrFactory: RendererConfiguration | (() => RendererConfiguration),
): EnvironmentProviders {
  return makeEnvironmentProviders([
    {
      provide: A2UI_RENDERER_CONFIG,
      ...(typeof configOrFactory === 'function'
        ? {useFactory: configOrFactory}
        : {useValue: configOrFactory}),
    },
    // Switch web_core to Angular signals before any `MessageProcessor` or `NodeResolver`
    // exists, so every signal they create is tracked by Angular `computed` and `effect`.
    provideEnvironmentInitializer(() => initializeAngularReactivity(inject(EnvironmentInjector))),
  ]);
}

export {provideA2Ui as provideA2UI};

/**
 * Manages A2UI rendering sessions by bridging the MessageProcessor to Angular.
 *
 * This service is the central entry point for the A2UI renderer. It maintains a
 * {@link MessageProcessor} that turns A2UI protocol messages into a reactive
 * {@link SurfaceGroupModel}.
 */
@Injectable({providedIn: 'root'})
export class A2uiRendererService implements OnDestroy {
  private _messageProcessor: MessageProcessor<AngularCatalogComponent>;
  private readonly _injector = inject(Injector);
  private readonly _config = inject(A2UI_RENDERER_CONFIG, {optional: true});

  constructor() {
    initializeAngularReactivity(this._injector.get(EnvironmentInjector));
    // Angular components wrapped as Web Components need an injector when a universal container
    // creates them outside of ComponentHostComponent.
    setDefaultUniversalInjector(this._injector);
    this._messageProcessor = new MessageProcessor<AngularCatalogComponent>(
      this._config?.catalogs ?? [],
      this._config?.actionHandler,
      this._config?.processorOptions,
    );
    registerSurfaceGroupInjector(this._messageProcessor.model, this._injector);
  }

  /**
   * Processes a list or envelope of A2UI messages and updates the internal surface models.
   *
   * This should be called whenever new messages arrive from an agent or orchestrator.
   *
   * @param messages The messages or envelope to process.
   */
  processMessages(
    messages: unknown[] | ProcessableMessagePayload | Record<string, unknown> | any,
  ): void {
    this._messageProcessor.processMessages(messages as ProcessableMessagePayload);
  }

  /**
   * Processes one or more messages, catching validation or processing errors and returning them
   * as outbound error envelopes instead of throwing.
   */
  processMessagesWithErrors(messages: unknown, context?: ExecutionContext): RendererErrorMessage[] {
    return this._messageProcessor.processMessagesWithErrors(messages, context);
  }

  /**
   * Asynchronously processes a list or envelope of A2UI messages and awaits any pending
   * function calls.
   *
   * @param messages The messages or envelope to process.
   */
  async processMessagesAsync(
    messages: unknown[] | ProcessableMessagePayload | Record<string, unknown> | any,
  ): Promise<void> {
    await this._messageProcessor.processMessagesAsync(messages as ProcessableMessagePayload);
  }

  /**
   * Generates the renderer capability payload for the requested protocol versions.
   */
  getRendererCapabilities(options: CapabilitiesOptions): RendererCapabilities {
    return this._messageProcessor.getRendererCapabilities(options);
  }

  /**
   * Serializes data models for active surfaces with `sendDataModel` enabled, or returns
   * `undefined` if none match.
   */
  getRendererDataModel(version?: ProtocolVersion): Record<string, unknown> | undefined {
    return this._messageProcessor.getRendererDataModel(version);
  }

  /**
   * Calls an agent function on a specific surface and returns a promise for the result.
   *
   * @param surfaceId The target surface ID.
   * @param call The function name or call descriptor.
   * @param argsOrOptions Function arguments or call options.
   * @param options Call options if arguments were provided.
   */
  callAgentFunction<TRes = unknown>(
    surfaceId: string,
    call: string | {call: string; args?: Record<string, unknown>; catalogId?: string},
    argsOrOptions?: Record<string, unknown> | CallOptions,
    options?: CallOptions,
  ): Promise<TRes> {
    if (typeof call === 'string') {
      const fnCall = {call, args: argsOrOptions as Record<string, unknown> | undefined};
      return this._messageProcessor.callAgentFunction<TRes>(surfaceId, fnCall as any, options);
    }
    return this._messageProcessor.callAgentFunction<TRes>(
      surfaceId,
      call as any,
      argsOrOptions as CallOptions | undefined,
    );
  }

  /**
   * The underlying MessageProcessor instance.
   */
  get processor(): MessageProcessor<AngularCatalogComponent> {
    return this._messageProcessor;
  }

  /**
   * The current surface group model containing all active surfaces.
   *
   * Surfaces can be retrieved from this group using their `surfaceId`.
   */
  get surfaceGroup(): SurfaceGroupModel<AngularCatalogComponent> {
    return this._messageProcessor.model;
  }

  ngOnDestroy(): void {
    registerSurfaceGroupInjector(this._messageProcessor.model, undefined);
    this._messageProcessor.dispose();
    this._messageProcessor.model.dispose();
    clearDefaultUniversalInjector(this._injector);
  }
}
