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

package com.example.delivery.chat

import android.content.res.Resources
import com.example.delivery.Brand
import com.example.delivery.R
import com.example.delivery.a2ui.DemoMessages
import com.example.delivery.order.DemoOrder
import com.example.delivery.order.DemoOrderStore
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * The demo aids of the overflow menu: what you can do behind the agent's back, to see how the
 * renderer and the agent react.
 *
 * The aids reach the renderer only through [ChatSession.injectAgentMessage], as a message of the
 * agent would. Each one works in a fresh chat: an aid that needs a surface says so if the chat
 * doesn't have it.
 *
 * The aids that write to a surface wait for the agent's reply to finish, as the menu does: the
 * rest of a reply that is streaming in would undo what they wrote.
 *
 * @param clearChat empties the chat and the renderer's surfaces
 */
class DemoAids(
    private val chat: ChatSession,
    private val orderStore: DemoOrderStore,
    private val resources: Resources,
    private val clearChat: () -> Unit,
) {
    /** The kitchen dispatches the order: the status of the order card flips in place. */
    fun kitchenOnItsWay() {
        if (chat.uiState.value.isAgentReplying) return
        orderStore.updateStatus(DemoOrder.StatusOnItsWay)
        injectUpdate(
            surfaceId = DemoMessages.OrderSurface,
            path = DemoMessages.StatusLabelPath,
            value = JsonPrimitive(Brand.statusLabel(DemoOrder.StatusOnItsWay)),
            noSurfaceNotice = R.string.no_order_surface,
        )
    }

    /**
     * The order arrives early: the countdown drops to zero, and then dispatches its action by
     * itself. A countdown only runs while it's on screen, so the chat scrolls to it.
     */
    fun kitchenArrivedEarly() {
        if (chat.uiState.value.isAgentReplying) return
        orderStore.arriveNow()
        val isInjected =
            injectUpdate(
                surfaceId = DemoMessages.CountdownSurface,
                path = DemoMessages.EtaSecondsPath,
                value = JsonPrimitive(0),
                noSurfaceNotice = R.string.no_countdown_surface,
            )
        if (isInjected) chat.revealSurface(DemoMessages.CountdownSurface)
    }

    /**
     * Turns holding back rendering errors on or off. Turning it off sends the errors that were held
     * to the agent.
     */
    fun setHoldErrors(enabled: Boolean) = chat.setHoldErrors(enabled)

    /** Replays the agent's last reply to a prompt slowly, in a new chat, to show how it loads. */
    fun replayLastReplySlowly() {
        if (!canReplay()) return
        clearChat()
        chat.replayLastReply()
    }

    /** Replays the agent's last reply to a prompt in a new chat, one A2UI message per tap. */
    fun replayStepByStep() {
        if (!canReplay()) return
        clearChat()
        chat.replayStepByStep()
    }

    fun nextReplayStep() = chat.nextReplayStep()

    /**
     * Restores the original order, in a new chat. Its delivery clock starts with the next
     * prompt.
     */
    fun resetDemoOrder() {
        if (chat.uiState.value.isAgentReplying) return
        orderStore.reset()
        clearChat()
    }

    private fun canReplay(): Boolean =
        chat.uiState.value.canReplay && !chat.uiState.value.isAgentReplying

    /**
     * Sets [path] of the surface [surfaceId] to [value] if the surface is live in this chat, and
     * shows [noSurfaceNotice] if it isn't.
     *
     * @return whether the surface is live
     */
    private fun injectUpdate(
        surfaceId: String,
        path: String,
        value: JsonElement,
        noSurfaceNotice: Int,
    ): Boolean {
        if (surfaceId !in chat.liveSurfaceIds) {
            chat.showNotice(resources.getString(noSurfaceNotice))
            return false
        }
        chat.injectAgentMessage(DemoMessages.updateDataModel(surfaceId, path, value))
        return true
    }
}
