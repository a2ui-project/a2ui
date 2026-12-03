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

import android.content.ClipData
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.example.delivery.R
import kotlinx.coroutines.launch

/** Shows JSON messages, pretty-printed and selectable, with a button that copies them. */
@Composable
internal fun JsonCard(messages: List<String>, modifier: Modifier = Modifier) {
    val json = remember(messages) { messages.joinToString("\n\n", transform = ::prettyPrintJson) }
    val clipboard = LocalClipboard.current
    val coroutineScope = rememberCoroutineScope()
    val clipLabel = stringResource(R.string.a2ui_json)
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
    ) {
        Column {
            TextButton(
                onClick = {
                    val clipEntry = ClipEntry(ClipData.newPlainText(clipLabel, json))
                    coroutineScope.launch { clipboard.setClipEntry(clipEntry) }
                },
                modifier = Modifier.align(Alignment.End).padding(top = 4.dp, end = 4.dp),
            ) {
                Text(stringResource(R.string.copy_json))
            }
            SelectionContainer {
                Text(
                    text = json,
                    modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp),
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
    }
}

/**
 * Pretty-prints [json] like `Json { prettyPrint = true }`, with each value of an object or an array
 * on its own line. Instead of parsing the JSON, it follows its brackets and commas, so that it also
 * formats malformed JSON, such as a message that misses a closing brace or that was cut off. Only
 * the whitespace outside strings changes.
 */
internal fun prettyPrintJson(json: String): String = buildString {
    var depth = 0
    var isInString = false
    var isEscaped = false
    var isAfterWhitespace = false
    for (char in json.trim()) {
        if (isInString) {
            append(char)
            when {
                isEscaped -> isEscaped = false
                char == '\\' -> isEscaped = true
                char == '"' -> isInString = false
            }
            continue
        }
        if (char.isWhitespace()) {
            isAfterWhitespace = true
            continue
        }
        val previous = lastOrNull()
        when {
            char == '}' || char == ']' -> {
                depth = (depth - 1).coerceAtLeast(0)
                // An empty object or array stays on one line, as {} or [].
                if (previous != null && previous != '{' && previous != '[') appendLineBreak(depth)
            }
            previous == '{' || previous == '[' || previous == ',' -> appendLineBreak(depth)
            previous == ':' -> append(' ')
            // Keeps apart the values that only whitespace separates in malformed JSON, like `1 2`.
            isAfterWhitespace && char != ',' && char != ':' -> append(' ')
        }
        append(char)
        isAfterWhitespace = false
        when (char) {
            '{', '[' -> depth++
            '"' -> isInString = true
        }
    }
}

private fun StringBuilder.appendLineBreak(depth: Int) {
    append('\n')
    repeat(depth) { append("    ") }
}
