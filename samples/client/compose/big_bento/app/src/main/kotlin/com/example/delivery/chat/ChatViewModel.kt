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

package com.example.delivery.chat

import android.app.Application
import androidx.a2ui.compose.runtime.A2uiMessageParser
import androidx.a2ui.compose.runtime.A2uiMessageProcessor
import androidx.a2ui.model.processor.processInput
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.example.delivery.a2ui.buildSystemInstruction
import com.example.delivery.a2ui.catalog.createCatalog
import com.example.delivery.a2ui.clearSurfaces
import com.example.delivery.order.DemoOrderStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/**
 * The view model of the Help screen: the conversation with the agent, and what connects it to the
 * A2UI renderer.
 */
class ChatViewModel(
    application: Application,
    apiKeyStore: ApiKeyStore,
    orderStore: DemoOrderStore,
) : ViewModel() {

    private val catalog = createCatalog(application)
    private val processor = A2uiMessageProcessor(catalogs = listOf(catalog))
    private val parser = A2uiMessageParser()

    private val chat =
        ChatSession(
            agent =
                GeminiAgent(
                    systemInstruction = buildSystemInstruction(application.resources, catalog),
                    apiKey = { apiKeyStore.apiKey },
                    serviceTier = { apiKeyStore.serviceTier },
                ),
            apiKeyStore = apiKeyStore,
            orderStore = orderStore,
            scope = viewModelScope,
            onA2uiMessage = { processor.processInput(parser, it) },
            surfaces = processor.activeSurfaces,
        )

    init {
        viewModelScope.launch(Dispatchers.Default) {
            processor.collectMessages()
        }
        viewModelScope.launch { processor.outboundEvents.collect { chat.sendClientMessage(it) } }
    }

    val uiState: StateFlow<ChatUiState> = chat.uiState

    val systemInstruction: String
        get() = chat.systemInstruction

    /** The demo aids of the overflow menu. */
    val demoAids = DemoAids(chat, orderStore, application.resources, clearChat = ::clearChat)

    fun sendPrompt(prompt: String) = chat.sendPrompt(prompt)

    /** Starts a new conversation with the agent, in an empty chat. */
    fun clearChat() {
        if (uiState.value.isAgentReplying) return
        processor.clearSurfaces()
        chat.clear()
    }

    fun saveApiKey(apiKey: String, usePriorityTier: Boolean) =
        chat.saveApiKey(apiKey, usePriorityTier)

    fun onErrorShown() = chat.onErrorShown()

    fun onMessageRevealed() = chat.onMessageRevealed()

    companion object {
        /** Creates a [ChatViewModel] that chats with Gemini. */
        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                val application = checkNotNull(this[APPLICATION_KEY]) { "No application" }
                ChatViewModel(
                    application = application,
                    apiKeyStore = ApiKeyStore(application),
                    orderStore = DemoOrderStore(application),
                )
            }
        }
    }
}
