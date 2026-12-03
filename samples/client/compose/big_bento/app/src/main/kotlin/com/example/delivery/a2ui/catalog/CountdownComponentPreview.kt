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

package com.example.delivery.a2ui.catalog

import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.compose.ui.tooling.preview.A2uiPreviewParameterProvider
import androidx.a2ui.compose.ui.tooling.preview.A2uiSurfaceModelFactory
import androidx.compose.material3.a2ui.A2uiSurface
import androidx.compose.runtime.Composable
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.tooling.preview.PreviewParameter
import com.example.delivery.ui.theme.DeliveryTheme

@Preview(showBackground = true, widthDp = 360)
@Composable
private fun CountdownComponentPreview(
    @PreviewParameter(CountdownPreviewProvider::class) surfaceFactory: A2uiSurfaceModelFactory
) {
    DeliveryTheme { A2uiSurface(surfaceModel = surfaceFactory.create()) }
}

class CountdownPreviewProvider :
    A2uiPreviewParameterProvider(
        catalog = A2uiCatalog(catalogId = "preview", components = listOf(CountdownComponent)),
        namedJsonMessages =
            mapOf(
                "Seven minutes" to countdownMessages(etaSeconds = 420),
                "Arrived" to countdownMessages(etaSeconds = 0),
            ),
    )

private fun countdownMessages(etaSeconds: Int) =
    listOf(
        """{"version":"v0.9","createSurface":{"surfaceId":"countdown","catalogId":"preview"}}""",
        """
        {"version":"v0.9","updateComponents":{"surfaceId":"countdown","components":[
          {"id":"root","component":"Countdown","seconds":{"path":"/etaSeconds"},
           "onFinished":{"event":{"name":"arrived"}}}
        ]}}
        """,
        """
        {"version":"v0.9","updateDataModel":
          {"surfaceId":"countdown","path":"/etaSeconds","value":$etaSeconds}}
        """,
    )
