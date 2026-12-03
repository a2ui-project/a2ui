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

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.a2ui.A2uiSurface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.example.delivery.R
import com.example.delivery.chat.ChatMessage
import com.example.delivery.chat.ChatMessage.AgentReply
import com.example.delivery.chat.ChatMessage.AppMessage
import com.example.delivery.chat.ChatMessage.ClientMessage
import com.example.delivery.chat.ChatMessage.UserPrompt
import com.example.delivery.ui.components.BrandMark
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first

/**
 * The messages of the chat, with the newest at the bottom.
 *
 * @param messages the messages of the chat, oldest first
 * @param modifier the [Modifier] to be applied to the list
 * @param revealMessageId the ID of a message to scroll to, or null
 * @param onRevealed called once the list has scrolled to that message
 */
@Composable
fun MessageList(
    messages: List<ChatMessage>,
    modifier: Modifier = Modifier,
    revealMessageId: Long? = null,
    onRevealed: () -> Unit = {},
) {
    val listState = rememberLazyListState()
    // The list is reversed, so the newest message is the first item.
    LaunchedEffect(messages.size) { listState.animateScrollToItem(0) }
    if (revealMessageId != null) {
        // The effect waits, and the chat can get a message meanwhile.
        val currentMessages by rememberUpdatedState(messages)
        val currentOnRevealed by rememberUpdatedState(onRevealed)
        LaunchedEffect(revealMessageId) {
            // A new message may be scrolling into view. The effect above started that scroll
            // before this one runs, and the list settles first.
            snapshotFlow { listState.isScrollInProgress }.first { !it }
            // A message that is on screen stays where it is. Scrolling to it would push the
            // messages below it out of view, such as what the app has just sent.
            val isOnScreen = listState.layoutInfo.visibleItemsInfo.any { it.key == revealMessageId }
            val index = currentMessages.asReversed().indexOfFirst { it.id == revealMessageId }
            if (!isOnScreen && index != -1) {
                try {
                    listState.animateScrollToItem(index)
                } catch (e: CancellationException) {
                    // Another scroll took over: the one to a new message, or a touch. The reveal
                    // is over all the same, unless it is this effect that was cancelled.
                    ensureActive()
                }
            }
            currentOnRevealed()
        }
    }

    LazyColumn(
        modifier = modifier,
        state = listState,
        contentPadding = PaddingValues(16.dp),
        // Keeps the newest message in view while it streams in and grows.
        reverseLayout = true,
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.Bottom),
    ) {
        items(messages.asReversed(), key = { it.id }, contentType = { it::class }) { message ->
            when (message) {
                is UserPrompt -> UserPromptBubble(message.text)
                is ClientMessage -> ClientMessageItem(message, listState)
                is AppMessage -> AppMessageItem(message, listState)
                is AgentReply -> AgentReplyItem(message, listState)
            }
        }
    }
}

@Composable
private fun UserPromptBubble(text: String, modifier: Modifier = Modifier) {
    Box(modifier = modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        Surface(
            modifier = Modifier.padding(start = 48.dp),
            shape = MaterialTheme.shapes.large,
            color = MaterialTheme.colorScheme.primaryContainer,
        ) {
            Text(text, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
        }
    }
}

/**
 * An A2UI message of the app for the agent: an action that the user triggered in a surface, or an
 * error that the renderer reported, which says so if the demo holds it back. Clicking it shows the
 * message.
 */
@Composable
private fun ClientMessageItem(
    message: ClientMessage,
    listState: LazyListState,
    modifier: Modifier = Modifier,
) {
    JsonToggle(
        json = message.json.lines(),
        listState = listState,
        spacing = 8.dp,
        modifier = modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.End,
    ) { _, onToggle ->
        AssistChip(
            onClick = onToggle,
            label = {
                val label =
                    when {
                        message.isHeld -> R.string.client_error_held
                        message.isError -> R.string.client_error
                        else -> R.string.client_action
                    }
                Text(stringResource(label, message.name))
            },
            leadingIcon = {
                Icon(
                    imageVector =
                        if (message.isError) Icons.Filled.Warning else Icons.AutoMirrored.Filled.Send,
                    contentDescription = null,
                    modifier = Modifier.size(AssistChipDefaults.IconSize),
                )
            },
            colors =
                if (message.isError) {
                    AssistChipDefaults.assistChipColors(
                        labelColor = MaterialTheme.colorScheme.error,
                        leadingIconContentColor = MaterialTheme.colorScheme.error,
                    )
                } else {
                    AssistChipDefaults.assistChipColors()
                },
        )
    }
}

/**
 * An A2UI message that the app applied by itself, as if the agent had sent it, such as the
 * kitchen's update of the order's status. It is on the agent's side of the chat. Clicking it shows
 * the message.
 */
@Composable
private fun AppMessageItem(
    message: AppMessage,
    listState: LazyListState,
    modifier: Modifier = Modifier,
) {
    JsonToggle(
        json = listOf(message.json),
        listState = listState,
        spacing = 8.dp,
        modifier = modifier.fillMaxWidth(),
    ) { _, onToggle ->
        AssistChip(
            onClick = onToggle,
            label = { Text(stringResource(R.string.app_message, message.description)) },
            leadingIcon = {
                Icon(
                    imageVector = Icons.Filled.Refresh,
                    contentDescription = null,
                    modifier = Modifier.size(AssistChipDefaults.IconSize),
                )
            },
        )
    }
}

/** A reply from the agent, under the assistant's avatar. */
@Composable
private fun AgentReplyItem(
    reply: AgentReply,
    listState: LazyListState,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            BrandMark(size = 28.dp)
            if (reply.text.isNotEmpty()) {
                Text(reply.text, style = MaterialTheme.typography.bodyLarge)
            } else {
                Text(
                    text = stringResource(R.string.brand_assistant),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        reply.surfaceModels.forEach {
            A2uiSurface(
                surfaceModel = it,
                modifier = Modifier.fillMaxWidth().heightIn(max = MaxSurfaceHeight),
            )
        }
        if (reply.isStreaming) {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
        } else if (reply.a2uiMessages.isNotEmpty()) {
            if (reply.text.isEmpty() && reply.surfaceIds.isEmpty()) {
                Text(
                    text = stringResource(R.string.ui_updated),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            JsonToggle(reply.a2uiMessages, listState, spacing = 12.dp) { isJsonVisible, onToggle ->
                TextButton(onClick = onToggle) {
                    val label =
                        if (isJsonVisible) R.string.hide_a2ui_json else R.string.show_a2ui_json
                    Text(stringResource(label))
                }
            }
        }
    }
}

/**
 * A [toggle] that shows or hides [json] below it, [spacing] apart.
 *
 * Showing or hiding the JSON doesn't scroll the chat: the toggle stays where it is, and you can
 * scroll down to read the JSON.
 */
@Composable
private fun JsonToggle(
    json: List<String>,
    listState: LazyListState,
    spacing: Dp,
    modifier: Modifier = Modifier,
    horizontalAlignment: Alignment.Horizontal = Alignment.Start,
    toggle: @Composable (isJsonVisible: Boolean, onToggle: () -> Unit) -> Unit,
) {
    var isJsonVisible by rememberSaveable { mutableStateOf(false) }
    var isMeasuringJson by remember { mutableStateOf(false) }
    val jsonHeight = remember { intArrayOf(0) }

    fun scrollBy(delta: Int) {
        listState.requestScrollToItem(
            listState.firstVisibleItemIndex,
            listState.firstVisibleItemScrollOffset + delta,
        )
    }

    Column(modifier = modifier, horizontalAlignment = horizontalAlignment) {
        toggle(isJsonVisible) {
            if (isJsonVisible) {
                scrollBy(-jsonHeight[0])
            } else {
                isMeasuringJson = true
            }
            isJsonVisible = !isJsonVisible
        }
        if (isJsonVisible) {
            if (isMeasuringJson) {
                LaunchedEffect(Unit) {
                    withFrameNanos {}
                    scrollBy(jsonHeight[0])
                    isMeasuringJson = false
                }
            }
            JsonCard(
                messages = json,
                modifier =
                    Modifier.layout { measurable, constraints ->
                            val placeable = measurable.measure(constraints)
                            jsonHeight[0] = placeable.height
                            if (isMeasuringJson) {
                                layout(placeable.width, 0) {}
                            } else {
                                layout(placeable.width, placeable.height) { placeable.place(0, 0) }
                            }
                        }
                        .padding(top = spacing),
            )
        }
    }
}

/**
 * The maximum height of an A2UI surface in the chat.
 *
 * A surface can contain lazy layouts, such as the `List` component, and a vertically scrolling lazy
 * layout can't be measured with the unbounded height that it gets inside the chat's `LazyColumn`.
 * The limit is large, so that it doesn't cut off tall surfaces.
 */
internal val MaxSurfaceHeight = 4000.dp
