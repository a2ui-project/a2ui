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

package com.example.delivery.ui

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.delivery.R
import com.example.delivery.chat.ChatUiState
import com.example.delivery.chat.ChatViewModel
import com.example.delivery.chat.DemoAids
import com.example.delivery.chat.StepReplay
import com.example.delivery.ui.components.BrandMark

/** The Help screen, connected to a [ChatViewModel]. */
@Composable
fun ChatRoute(
    modifier: Modifier = Modifier,
    viewModel: ChatViewModel = viewModel(factory = ChatViewModel.Factory),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    ChatScreen(
        uiState = uiState,
        systemInstruction = viewModel.systemInstruction,
        demoAids = viewModel.demoAids,
        onSendPrompt = viewModel::sendPrompt,
        onClearChat = viewModel::clearChat,
        onSaveApiKey = viewModel::saveApiKey,
        onErrorShown = viewModel::onErrorShown,
        onMessageRevealed = viewModel::onMessageRevealed,
        modifier = modifier,
    )
}

/**
 * The Help screen: a chat with the support assistant, whose replies are native UI, and the demo
 * aids in the overflow menu.
 */
@Composable
fun ChatScreen(
    uiState: ChatUiState,
    systemInstruction: String,
    demoAids: DemoAids,
    onSendPrompt: (String) -> Unit,
    onClearChat: () -> Unit,
    onSaveApiKey: (String, Boolean) -> Unit,
    onErrorShown: () -> Unit,
    onMessageRevealed: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var isApiKeyDialogVisible by rememberSaveable { mutableStateOf(!uiState.hasApiKey) }
    var isInstructionVisible by rememberSaveable { mutableStateOf(false) }

    val snackbarHostState = remember { SnackbarHostState() }
    uiState.errorMessage?.let { errorMessage ->
        LaunchedEffect(errorMessage) {
            snackbarHostState.showSnackbar(errorMessage)
            onErrorShown()
        }
    }

    Scaffold(
        modifier = modifier,
        topBar = {
            ChatTopBar(
                uiState = uiState,
                demoAids = demoAids,
                onClearChat = onClearChat,
                onViewSystemInstruction = { isInstructionVisible = true },
                onOpenSettings = { isApiKeyDialogVisible = true },
            )
        },
        bottomBar = {
            PromptInput(
                canSend = uiState.hasApiKey && !uiState.isAgentReplying,
                onSend = onSendPrompt,
            )
        },
        floatingActionButton = {
            if (uiState.stepReplay?.isFinished == false) {
                ExtendedFloatingActionButton(
                    onClick = demoAids::nextReplayStep,
                    icon = { Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null) },
                    text = { Text(stringResource(R.string.next_message)) },
                )
            }
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { contentPadding ->
        Box(Modifier.fillMaxSize().padding(contentPadding)) {
            if (uiState.messages.isEmpty()) {
                EmptyChat(
                    canSendPrompt = uiState.hasApiKey,
                    onSendPrompt = onSendPrompt,
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                // The button of a step-by-step replay floats below the chat, not over the UI
                // that the replay builds.
                val isSteppingThroughReply = uiState.stepReplay?.isFinished == false
                MessageList(
                    messages = uiState.messages,
                    modifier =
                        Modifier.fillMaxSize()
                            .padding(bottom = if (isSteppingThroughReply) 72.dp else 0.dp),
                    revealMessageId = uiState.revealMessageId,
                    onRevealed = onMessageRevealed,
                )
            }
            uiState.stepReplay?.let { stepReplay ->
                StepReplayOverlay(
                    stepReplay = stepReplay,
                    modifier = Modifier.align(Alignment.TopCenter).padding(top = 8.dp),
                )
            }
        }
    }

    if (isInstructionVisible) {
        SystemInstructionViewer(
            instruction = systemInstruction,
            onDismiss = { isInstructionVisible = false },
        )
    }

    if (isApiKeyDialogVisible) {
        ApiKeyDialog(
            initialApiKey = uiState.apiKey,
            initialUsePriorityTier = uiState.usePriorityTier,
            onSave = { apiKey, usePriorityTier ->
                onSaveApiKey(apiKey, usePriorityTier)
                isApiKeyDialogVisible = false
            },
            onDismiss = { isApiKeyDialogVisible = false },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ChatTopBar(
    uiState: ChatUiState,
    demoAids: DemoAids,
    onClearChat: () -> Unit,
    onViewSystemInstruction: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    TopAppBar(
        title = {
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BrandMark(size = 32.dp)
                Column {
                    // The screen is the app's Help tab: a support assistant, not a chatbot.
                    Text(stringResource(R.string.help), style = MaterialTheme.typography.titleLarge)
                    Text(
                        text = stringResource(R.string.app_name),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
        },
        modifier = modifier,
        actions = {
            // A switch of the demo that is on shows next to the title.
            if (uiState.holdErrors) {
                TopBarBadge(
                    text = stringResource(R.string.held_errors, uiState.heldErrorCount),
                    color = MaterialTheme.colorScheme.errorContainer,
                )
            }
            IconButton(
                onClick = onClearChat,
                enabled = uiState.messages.isNotEmpty() && !uiState.isAgentReplying,
            ) {
                Icon(Icons.Filled.Delete, contentDescription = stringResource(R.string.clear_chat))
            }
            DemoMenu(uiState, demoAids, onViewSystemInstruction, onOpenSettings)
        },
    )
}

/**
 * Shows in the top bar that a switch of the demo is on: that errors are held back, and how many.
 */
@Composable
private fun TopBarBadge(text: String, color: Color, modifier: Modifier = Modifier) {
    Surface(
        modifier = modifier.padding(horizontal = 2.dp),
        shape = MaterialTheme.shapes.small,
        color = color,
    ) {
        Text(
            text = text,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelMedium,
        )
    }
}

/** The overflow menu, with the demo aids. */
@Composable
private fun DemoMenu(
    uiState: ChatUiState,
    demoAids: DemoAids,
    onViewSystemInstruction: () -> Unit,
    onOpenSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var isExpanded by remember { mutableStateOf(false) }
    val canReplay = uiState.canReplay && !uiState.isAgentReplying

    @Composable
    fun Item(
        @StringRes label: Int,
        enabled: Boolean = true,
        isChecked: Boolean = false,
        onClick: () -> Unit,
    ) {
        DropdownMenuItem(
            text = { Text(stringResource(label)) },
            onClick = {
                isExpanded = false
                onClick()
            },
            enabled = enabled,
            trailingIcon = { if (isChecked) Icon(Icons.Filled.Check, contentDescription = null) },
        )
    }

    Box(modifier) {
        IconButton(onClick = { isExpanded = true }) {
            Icon(Icons.Filled.MoreVert, contentDescription = stringResource(R.string.more_options))
        }
        DropdownMenu(expanded = isExpanded, onDismissRequest = { isExpanded = false }) {
            // The rest of a reply that is streaming in would undo what these write.
            val canInject = !uiState.isAgentReplying
            Item(
                label = R.string.kitchen_on_its_way,
                enabled = canInject,
                onClick = demoAids::kitchenOnItsWay,
            )
            Item(
                label = R.string.kitchen_arrived_early,
                enabled = canInject,
                onClick = demoAids::kitchenArrivedEarly,
            )
            HorizontalDivider()
            // Ticking it holds the rendering errors back. Unticking it sends the held ones.
            Item(R.string.hold_errors, isChecked = uiState.holdErrors) {
                demoAids.setHoldErrors(!uiState.holdErrors)
            }
            HorizontalDivider()
            Item(
                label = R.string.replay_last_reply_slowly,
                enabled = canReplay,
                onClick = demoAids::replayLastReplySlowly,
            )
            Item(
                label = R.string.replay_last_reply_step_by_step,
                enabled = canReplay,
                onClick = demoAids::replayStepByStep,
            )
            Item(R.string.view_system_instruction, onClick = onViewSystemInstruction)
            HorizontalDivider()
            Item(
                label = R.string.reset_demo_order,
                enabled = !uiState.isAgentReplying,
                onClick = demoAids::resetDemoOrder,
            )
            Item(R.string.settings, onClick = onOpenSettings)
        }
    }
}

/** Names the A2UI message that a step-by-step replay applied last, such as its number and type. */
@Composable
private fun StepReplayOverlay(stepReplay: StepReplay, modifier: Modifier = Modifier) {
    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.inverseSurface,
        shadowElevation = 4.dp,
    ) {
        Text(
            text =
                if (stepReplay.lastMessage == null) {
                    stringResource(R.string.step_replay_start, stepReplay.total)
                } else {
                    stringResource(
                        R.string.step_replay_message,
                        stepReplay.applied,
                        stepReplay.total,
                        stepReplay.lastMessage,
                    )
                },
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

/** Introduces the assistant, and suggests prompts to start with. */
@Composable
private fun EmptyChat(
    canSendPrompt: Boolean,
    onSendPrompt: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        BrandMark(size = 56.dp)
        Text(
            text = stringResource(R.string.brand_greeting),
            style = MaterialTheme.typography.headlineSmall,
            textAlign = TextAlign.Center,
        )
        Text(
            text = stringResource(R.string.brand_tagline),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Column(
            modifier = Modifier.widthIn(max = 480.dp).fillMaxWidth().padding(top = 4.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for (chip in SuggestionChips) {
                val prompt = stringResource(chip.prompt)
                SuggestedPrompt(
                    icon = chip.icon,
                    prompt = prompt,
                    enabled = canSendPrompt,
                    onClick = { onSendPrompt(prompt) },
                )
            }
        }
    }
}

/** A prompt that the empty chat suggests. */
internal class SuggestionChip(val icon: ImageVector, @StringRes val prompt: Int)

/** The prompts that the empty chat suggests. */
internal val SuggestionChips =
    listOf(
        SuggestionChip(Icons.Filled.ShoppingCart, R.string.chip_where_is_my_order),
        SuggestionChip(Icons.Filled.Place, R.string.chip_change_address),
        SuggestionChip(Icons.Filled.Notifications, R.string.chip_countdown),
        SuggestionChip(Icons.Filled.Favorite, R.string.chip_add_tip),
        SuggestionChip(Icons.Filled.Star, R.string.chip_pub_quiz),
    )

@Composable
private fun SuggestedPrompt(
    icon: ImageVector,
    prompt: String,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    OutlinedCard(onClick = onClick, modifier = modifier.fillMaxWidth(), enabled = enabled) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
            Text(prompt, style = MaterialTheme.typography.bodyLarge)
        }
    }
}

@Composable
private fun PromptInput(canSend: Boolean, onSend: (String) -> Unit, modifier: Modifier = Modifier) {
    val prompt = rememberTextFieldState()
    val canSendPrompt = canSend && prompt.text.isNotBlank()
    val sendPrompt = {
        onSend(prompt.text.toString())
        prompt.clearText()
    }

    Surface(modifier = modifier, color = MaterialTheme.colorScheme.surfaceContainer) {
        Row(
            modifier =
                Modifier.navigationBarsPadding()
                    .imePadding()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                state = prompt,
                modifier =
                    Modifier.weight(1f).onPreviewKeyEvent { event ->
                        val isEnter = event.key == Key.Enter || event.key == Key.NumPadEnter
                        if (!isEnter || event.isShiftPressed) return@onPreviewKeyEvent false
                        if (event.type == KeyEventType.KeyDown && canSendPrompt) sendPrompt()
                        true
                    },
                placeholder = {
                    Text(
                        stringResource(
                            R.string.prompt_placeholder,
                            stringResource(R.string.brand_assistant),
                        )
                    )
                },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                onKeyboardAction = { if (canSendPrompt) sendPrompt() },
                lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 4),
                shape = MaterialTheme.shapes.extraLarge,
            )
            FilledIconButton(onClick = sendPrompt, enabled = canSendPrompt) {
                Icon(
                    Icons.AutoMirrored.Filled.Send,
                    contentDescription = stringResource(R.string.send),
                )
            }
        }
    }
}
