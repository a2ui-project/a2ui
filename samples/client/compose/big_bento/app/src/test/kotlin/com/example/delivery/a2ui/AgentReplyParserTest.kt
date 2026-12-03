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

package com.example.delivery.a2ui

import com.google.common.truth.Truth.assertThat
import kotlinx.serialization.json.Json
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.JUnit4

@RunWith(JUnit4::class)
class AgentReplyParserTest {
    private val parser = AgentReplyParser()

    @Test
    fun append_completeReply_returnsMessagesAndText() {
        val messages = parser.append(reply("Here's your order.", CreateOrder, UpdateOrder))

        assertThat(messages).containsExactly(CreateOrder, UpdateOrder).inOrder()
        assertThat(parser.text).isEqualTo("Here's your order.")
        assertThat(parser.messages).containsExactly(CreateOrder, UpdateOrder).inOrder()
        assertThat(parser.createdSurfaceIds).containsExactly("order")
        assertThat(parser.finish()).isEmpty()
    }

    @Test
    fun append_textOnlyReply_returnsNoMessages() {
        val messages = parser.append("Sure, what can I check for you?")

        assertThat(messages).isEmpty()
        assertThat(parser.text).isEqualTo("Sure, what can I check for you?")
    }

    @Test
    fun append_replyInChunks_returnsEachMessageOnce() {
        val chunks = reply("On its way.", CreateOrder, CreateTip).chunked(5)

        val messages = chunks.flatMap(parser::append) + parser.finish()

        assertThat(messages).containsExactly(CreateOrder, CreateTip).inOrder()
        assertThat(parser.createdSurfaceIds).containsExactly("order", "tip").inOrder()
        assertThat(parser.text).isEqualTo("On its way.")
    }

    @Test
    fun append_streamingUpdateComponents_returnsEachComponentOnceComplete() {
        val start = parser.append("<a2ui-json>[$UpdateOrderStart")
        val first = parser.append("""$Root, {"id": "ti""")
        val second = parser.append("""tle", "component": "Text", "text": "Chip Happens"}""")
        val end = parser.append("]}}]</a2ui-json>")

        assertThat(start).isEmpty()
        assertThat(first.toJson()).containsExactly(updateOrder(Root).toJson())
        assertThat(second.toJson()).containsExactly(updateOrder(Title).toJson())
        assertThat(end).isEmpty()
        assertThat(parser.messages).containsExactly(UpdateOrder)
        assertThat(parser.finish()).isEmpty()
    }

    @Test
    fun append_updateComponentsCompletesWithComponent_returnsRemainingComponents() {
        val first = parser.append("""<a2ui-json>[$UpdateOrderStart$Root, {"id": "ti""")
        val end = parser.append("""tle", "component": "Text", "text": "Chip Happens"}]}}]</a2ui-json>""")

        assertThat(first.toJson()).containsExactly(updateOrder(Root).toJson())
        assertThat(end.toJson()).containsExactly(updateOrder(Title).toJson())
        assertThat(parser.messages).containsExactly(UpdateOrder)
    }

    @Test
    fun append_codeFencesAroundBlock_removesThemFromText() {
        parser.append("Sorted.\n```json\n<a2ui-json>[$CreateOrder]</a2ui-json>\n```")

        assertThat(parser.text).isEqualTo("Sorted.")
        assertThat(parser.messages).containsExactly(CreateOrder)
    }

    @Test
    fun append_partialOpeningTag_hidesItFromText() {
        parser.append("Right then. <a2ui")

        assertThat(parser.text).isEqualTo("Right then.")
    }

    @Test
    fun finish_cutOffMessage_returnsItForTheRendererToReport() {
        val cutOffMessage = """{"version": "v0.9", "deleteSurface": {"surfaceId": "ord"""
        parser.append("<a2ui-json>[$cutOffMessage")

        assertThat(parser.finish()).containsExactly(cutOffMessage)
    }
}

private const val CreateOrder =
    """{"version": "v0.9", "createSurface": {"surfaceId": "order", "catalogId": "basic"}}"""
private const val CreateTip =
    """{"version": "v0.9", "createSurface": {"surfaceId": "tip", "catalogId": "basic"}}"""
private const val Root = """{"id": "root", "component": "Text", "text": "London"}"""
private const val Title = """{"id": "title", "component": "Text", "text": "Chip Happens"}"""
private const val UpdateOrderStart =
    """{"version": "v0.9", "updateComponents": {"surfaceId": "order", "components": ["""
private const val UpdateOrder = "$UpdateOrderStart$Root, $Title]}}"

private fun updateOrder(vararg components: String) =
    "$UpdateOrderStart${components.joinToString()}]}}"

private fun reply(text: String, vararg messages: String) =
    "$text\n<a2ui-json>\n[\n${messages.joinToString(",\n")}\n]\n</a2ui-json>"

private fun String.toJson() = Json.parseToJsonElement(this)

private fun List<String>.toJson() = map { it.toJson() }
