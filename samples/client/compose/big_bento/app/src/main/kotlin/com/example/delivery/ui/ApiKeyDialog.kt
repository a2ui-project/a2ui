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
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import com.example.delivery.R

/**
 * Configures the Gemini API key and service tier that the assistant uses.
 *
 * @param initialApiKey the API key to edit
 * @param initialUsePriorityTier whether Priority inference (`service_tier = "priority"`) is on
 * @param onSave called with the saved API key and Priority tier setting
 * @param onDismiss called when the user dismisses the dialog without saving
 * @param modifier the [Modifier] to be applied to the dialog
 */
@Composable
fun ApiKeyDialog(
    initialApiKey: String,
    initialUsePriorityTier: Boolean,
    onSave: (apiKey: String, usePriorityTier: Boolean) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val apiKey = rememberTextFieldState(initialApiKey)
    var usePriorityTier by rememberSaveable { mutableStateOf(initialUsePriorityTier) }
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            Button(
                onClick = { onSave(apiKey.text.toString(), usePriorityTier) },
                enabled = apiKey.text.isNotBlank(),
            ) {
                Text(stringResource(R.string.save))
            }
        },
        modifier = modifier,
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.cancel))
            }
        },
        title = { Text(stringResource(R.string.gemini_api_key)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(
                    stringResource(
                        R.string.api_key_description,
                        stringResource(R.string.brand_assistant),
                    )
                )
                val linkText = stringResource(R.string.api_key_link)
                Text(
                    buildAnnotatedString {
                        withLink(LinkAnnotation.Url(ApiKeyUrl)) { append(linkText) }
                    }
                )
                OutlinedSecureTextField(
                    state = apiKey,
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text(stringResource(R.string.api_key_label)) },
                )
                Row(
                    modifier =
                        Modifier.fillMaxWidth()
                            .toggleable(
                                value = usePriorityTier,
                                role = Role.Switch,
                                onValueChange = { usePriorityTier = it },
                            ),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = stringResource(R.string.priority_tier),
                            style = MaterialTheme.typography.bodyLarge,
                        )
                        Text(
                            text = stringResource(R.string.priority_tier_description),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    Switch(
                        checked = usePriorityTier,
                        onCheckedChange = null,
                    )
                }
            }
        },
    )
}

private const val ApiKeyUrl = "https://aistudio.google.com/apikey"
