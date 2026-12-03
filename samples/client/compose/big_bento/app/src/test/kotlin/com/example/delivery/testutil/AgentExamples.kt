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

import com.example.delivery.a2ui.AgentReplyParser

/**
 * An example reply of the system instruction.
 *
 * @property prompt what it replies to: the user's prompt, or `event:<name>` for an action
 * @property reply the reply as the model would write it
 * @property messages the A2UI messages of the reply
 */
class AgentExample(val prompt: String, val reply: String, val messages: List<String>)

/** The example replies of the system [instruction], in its order. */
fun examplesOf(instruction: String): List<AgentExample> =
    ExampleTurn.findAll(instruction.substringAfter("## Examples"))
        .map { turn ->
            val (user, reply) = turn.destructured
            val parser = AgentReplyParser()
            parser.append(reply)
            parser.finish()
            val action = ActionName.find(user)?.groupValues?.get(1)
            AgentExample(action?.let { "event:$it" } ?: user.trim(), reply, parser.messages)
        }
        .toList()

/** A turn of the examples: what the user or the app sent after the app context, and the reply. */
private val ExampleTurn =
    Regex(
        """User: <app-context>\n.*?\n</app-context>\n(.*?)\nAssistant:\n(.*?</a2ui-json>)""",
        RegexOption.DOT_MATCHES_ALL,
    )

private val ActionName = Regex(""""action":\{"name":"(\w+)"""")
