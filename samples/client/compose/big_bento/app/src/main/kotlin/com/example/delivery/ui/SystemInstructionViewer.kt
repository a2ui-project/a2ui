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
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import com.example.delivery.R
import com.example.delivery.a2ui.CatalogSchemaHeader
import com.example.delivery.a2ui.SchemasHeader
import java.text.NumberFormat
import java.util.Locale
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * Shows the system instruction that the agent follows, full screen: with its character count, a
 * search, and an action that jumps to the schema of the component catalog.
 *
 * The JSON schemas show [pretty-printed][instructionDisplayLines], so that a search can go to a
 * line inside one. A match shows well below the top of the list, with the lines that lead to it:
 * the description of a component is the last line of its schema.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SystemInstructionViewer(
    instruction: String,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val lines = remember(instruction) { instructionDisplayLines(instruction) }
    val catalogLineIndex =
        remember(lines) {
            lines.indexOfFirst { it.trim() == CatalogSchemaHeader }.coerceAtLeast(0)
        }
    val numberFormat = remember { NumberFormat.getIntegerInstance(Locale.UK) }
    val charCountText = remember(instruction) { numberFormat.format(instruction.length) }

    var query by rememberSaveable { mutableStateOf("") }
    val matchingLineIndices =
        remember(lines, query) {
            if (query.isBlank()) {
                emptyList()
            } else {
                lines.indices.filter { lines[it].contains(query, ignoreCase = true) }
            }
        }
    var activeMatchOrdinal by remember(matchingLineIndices) { mutableIntStateOf(0) }

    val listState = rememberLazyListState(initialFirstVisibleItemIndex = 0)
    val coroutineScope = rememberCoroutineScope()

    LaunchedEffect(matchingLineIndices, activeMatchOrdinal) {
        if (matchingLineIndices.isNotEmpty()) {
            val targetLine =
                matchingLineIndices[activeMatchOrdinal.coerceIn(matchingLineIndices.indices)]
            // The list has no height before its first layout, which comes after this effect
            // starts if the viewer is recreated with a query: when the theme changes.
            val viewportHeight =
                snapshotFlow { listState.layoutInfo.viewportSize.height }.first { it > 0 }
            // A negative offset puts the line that far below the top of the list.
            listState.scrollToItem(targetLine, -(viewportHeight * MatchPosition).toInt())
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties =
            DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        // The dialog has a window of its own, whose status bar icons would stay white.
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        val isLightTheme = MaterialTheme.colorScheme.background.luminance() > 0.5f
        if (window != null) {
            SideEffect {
                WindowCompat.getInsetsController(window, window.decorView)
                    .isAppearanceLightStatusBars = isLightTheme
            }
        }
        Scaffold(
            modifier = modifier.fillMaxSize(),
            topBar = {
                TopAppBar(
                    title = {
                        Column {
                            Text(
                                text = stringResource(R.string.system_instruction_title),
                                style = MaterialTheme.typography.titleMedium,
                            )
                            Text(
                                text =
                                    stringResource(
                                        R.string.system_instruction_stats,
                                        charCountText,
                                    ),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    },
                    navigationIcon = {
                        IconButton(onClick = onDismiss) {
                            Icon(
                                Icons.Filled.Close,
                                contentDescription = stringResource(R.string.close),
                            )
                        }
                    },
                    actions = {
                        TextButton(
                            onClick = {
                                coroutineScope.launch { listState.scrollToItem(catalogLineIndex) }
                            }
                        ) {
                            Text(stringResource(R.string.jump_to_catalog_schema))
                        }
                    },
                )
            },
        ) { innerPadding ->
            // The list ends above the keyboard, so that a match is never behind it.
            Column(
                modifier =
                    Modifier.fillMaxSize()
                        .padding(innerPadding)
                        .consumeWindowInsets(innerPadding)
                        .imePadding()
            ) {
                Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
                    Row(
                        modifier =
                            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedTextField(
                            value = query,
                            onValueChange = { query = it },
                            modifier = Modifier.weight(1f),
                            singleLine = true,
                            leadingIcon = {
                                Icon(Icons.Filled.Search, contentDescription = null)
                            },
                            trailingIcon = {
                                if (query.isNotEmpty()) {
                                    Text(
                                        text =
                                            if (matchingLineIndices.isEmpty()) {
                                                "0/0"
                                            } else {
                                                "${activeMatchOrdinal + 1}/${matchingLineIndices.size}"
                                            },
                                        style = MaterialTheme.typography.labelMedium,
                                        modifier = Modifier.padding(end = 8.dp),
                                    )
                                }
                            },
                            placeholder = { Text(stringResource(R.string.search_instruction)) },
                        )
                        if (matchingLineIndices.isNotEmpty()) {
                            IconButton(
                                onClick = {
                                    activeMatchOrdinal =
                                        if (activeMatchOrdinal == 0) {
                                            matchingLineIndices.lastIndex
                                        } else {
                                            activeMatchOrdinal - 1
                                        }
                                }
                            ) {
                                Icon(
                                    Icons.Filled.KeyboardArrowUp,
                                    contentDescription = stringResource(R.string.previous_match),
                                )
                            }
                            IconButton(
                                onClick = {
                                    activeMatchOrdinal =
                                        (activeMatchOrdinal + 1) % matchingLineIndices.size
                                }
                            ) {
                                Icon(
                                    Icons.Filled.KeyboardArrowDown,
                                    contentDescription = stringResource(R.string.next_match),
                                )
                            }
                        }
                    }
                }

                val highlightBackground = MaterialTheme.colorScheme.tertiaryContainer
                val highlightForeground = MaterialTheme.colorScheme.onTertiaryContainer

                SelectionContainer(modifier = Modifier.fillMaxSize()) {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(16.dp),
                    ) {
                        itemsIndexed(lines) { _, line ->
                            val styled =
                                if (query.isBlank()) {
                                    AnnotatedString(line)
                                } else {
                                    highlightOccurrences(
                                        line = line,
                                        query = query,
                                        highlightStyle =
                                            SpanStyle(
                                                background = highlightBackground,
                                                color = highlightForeground,
                                            ),
                                    )
                                }
                            Text(
                                text = styled,
                                fontFamily = FontFamily.Monospace,
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * The lines of [instruction] as the viewer shows them.
 *
 * Each JSON schema of the instruction is a single line, the catalog's of some 30,000 characters,
 * which is hundreds of rows on a phone. So the schemas are pretty-printed, for display only: the
 * agent gets the instruction as it is, and the other lines, such as the compact JSON of the
 * examples, show as the agent reads them.
 */
internal fun instructionDisplayLines(instruction: String): List<String> {
    var isInSchemas = false
    return instruction.lines().flatMap { line ->
        when {
            line.startsWith("## ") -> {
                isInSchemas = line.trim() == SchemasHeader
                listOf(line)
            }
            isInSchemas && line.startsWith("{") -> prettyPrintJson(line).lines()
            else -> listOf(line)
        }
    }
}

/** How far down the list a match of the search shows, as a fraction of the list's height. */
private const val MatchPosition = 2f / 3

private fun highlightOccurrences(
    line: String,
    query: String,
    highlightStyle: SpanStyle,
): AnnotatedString = buildAnnotatedString {
    var cursor = 0
    while (cursor < line.length) {
        val hit = line.indexOf(query, startIndex = cursor, ignoreCase = true)
        if (hit == -1) {
            append(line.substring(cursor))
            break
        }
        if (hit > cursor) append(line.substring(cursor, hit))
        withStyle(highlightStyle) { append(line.substring(hit, hit + query.length)) }
        cursor = hit + query.length
    }
}
