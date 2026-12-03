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

package com.example.delivery.testutil

import androidx.a2ui.compose.runtime.A2uiMessageParser
import androidx.a2ui.compose.runtime.A2uiMessageProcessor
import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.model.processor.processInput
import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.a2ui.model.protocol.A2uiClientToServerMessage
import androidx.a2ui.model.protocol.A2uiDeleteSurfaceMessage
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.a2ui.A2uiSurface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.ComposeUiTest
import androidx.compose.ui.unit.dp
import kotlin.coroutines.ContinuationInterceptor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestDispatcher

/**
 * Renders the agent's A2UI messages in a Compose test as the app does: a real message processor
 * with [catalog], and its surfaces in the composition.
 *
 * The renderer validates a message when it processes it: a component or a function that the
 * catalog doesn't have is reported then, before anything is composed. What only shows when a
 * component composes are the errors of running it, such as a function call that fails with its
 * arguments, or a photo that doesn't load. So a test that only processes messages misses errors.
 *
 * Create it in the block of `runComposeUiTest`, put its [Surfaces] in the content, and [close] it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class TestRenderer private constructor(catalog: A2uiCatalog, private val dispatcher: TestDispatcher) {
    private val processor = A2uiMessageProcessor(catalogs = listOf(catalog))
    private val messageParser = A2uiMessageParser()
    private val scope = CoroutineScope(dispatcher + Job())
    private val clientMessages = mutableListOf<A2uiClientToServerMessage>()

    init {
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            processor.outboundEvents.collect { clientMessages += it }
        }
        scope.launch { processor.collectMessages() }
    }

    /** The live surfaces, as the chat shows them. */
    @Composable
    fun Surfaces() {
        val surfaces by processor.activeSurfaces.collectAsState()
        for (surface in surfaces) {
            key(surface.id) {
                A2uiSurface(surface, Modifier.fillMaxWidth().heightIn(max = 4000.dp))
            }
        }
    }

    /**
     * Sends [messages] to the renderer, and lets it process them and compose the surfaces.
     *
     * @return the errors that the renderer reported
     */
    fun ComposeUiTest.render(messages: List<String>): List<A2uiClientErrorMessage> {
        clientMessages.clear()
        messages.forEach { processor.processInput(messageParser, it) }
        settle()
        return clientMessages.filterIsInstance<A2uiClientErrorMessage>()
    }

    /** Deletes the surfaces, and stops the renderer. */
    fun ComposeUiTest.close() {
        processor.activeSurfaces.value.forEach {
            processor.processMessage(A2uiDeleteSurfaceMessage(it.id))
        }
        settle()
        scope.cancel()
    }

    /** Runs the processor and the composition in turns, until neither has anything left to do. */
    private fun ComposeUiTest.settle() {
        var quietRounds = 0
        while (quietRounds < 2) {
            val before = clientMessages.size
            // The processor works on the test's scheduler. This doesn't advance its clock.
            dispatcher.scheduler.runCurrent()
            waitForIdle()
            quietRounds = if (clientMessages.size == before) quietRounds + 1 else 0
        }
    }

    companion object {
        /** Creates a renderer that works on the scheduler of the test that calls this. */
        suspend fun create(catalog: A2uiCatalog): TestRenderer {
            val dispatcher = currentCoroutineContext()[ContinuationInterceptor] as TestDispatcher
            return TestRenderer(catalog, dispatcher)
        }
    }
}
