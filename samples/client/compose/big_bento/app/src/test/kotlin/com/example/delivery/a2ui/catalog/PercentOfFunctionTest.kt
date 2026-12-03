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
import androidx.a2ui.compose.ui.testing.A2uiTestController
import androidx.a2ui.compose.ui.testing.A2uiTestSurface
import androidx.a2ui.model.catalog.A2uiFunction
import androidx.a2ui.model.catalog.A2uiFunctionDefinition
import androidx.a2ui.model.catalog.A2uiFunctionReturnType
import androidx.a2ui.model.protocol.A2uiComponentPayload
import androidx.a2ui.model.protocol.A2uiDataPath
import androidx.a2ui.model.protocol.A2uiException
import androidx.a2ui.model.protocol.A2uiExecutionContext
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.a2ui.catalog.MaterialA2uiBasicCatalogV1Defaults
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.v2.runComposeUiTest
import com.example.delivery.testutil.basicCatalog
import com.google.common.truth.Truth.assertThat
import java.util.Locale
import kotlin.test.assertFailsWith
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class PercentOfFunctionTest {
    private val percentOf: A2uiFunction = PercentOfFunction

    @Test
    fun definition_describesPercentOfNumberFunction() {
        assertThat(percentOf.definition.name).isEqualTo("percentOf")
        assertThat(percentOf.definition.returnType)
            .isEqualTo(A2uiFunctionReturnType.NUMBER)
        assertThat(percentOf.definition.description)
            .isEqualTo(
                "Returns percent% of amount. Use it for tips and discounts. Never compute these yourself."
            )
    }

    @Test
    fun execute_computesExactPercentageOfAmount() {
        val result =
            percentOf.execute(
                args = mapOf("amount" to 24.0, "percent" to 10),
                executionContext = UnusedExecutionContext,
            )

        assertThat(result).isEqualTo(2.4)
    }

    @Test
    fun execute_missingArguments_throwsValidationException() {
        assertFailsWith<A2uiException.A2uiValidationException> {
            percentOf.execute(
                args = mapOf("amount" to 24.0),
                executionContext = UnusedExecutionContext,
            )
        }
    }

    @Test
    fun insideFormatCurrency_rendersTwoPoundsFortyInUkLocale() = runComposeUiTest {
        val previousLocale = Locale.getDefault()
        Locale.setDefault(Locale.UK)
        try {
            val context = RuntimeEnvironment.getApplication()
            val basicCatalog = basicCatalog(context)
            val catalog =
                A2uiCatalog(
                    catalogId = "test",
                    components = listOf(MaterialA2uiBasicCatalogV1Defaults.text),
                    functions = basicCatalog.functions + percentOf,
                )
            val controller =
                A2uiTestController(
                    catalog = catalog,
                    initialData = mapOf("total" to 24, "tipPercent" to 10),
                    initialComponents =
                        listOf(
                            A2uiComponentPayload(
                                id = "root",
                                type = "Text",
                                properties =
                                    mapOf(
                                        "text" to
                                            mapOf(
                                                "call" to "formatString",
                                                "args" to
                                                    mapOf(
                                                        "value" to
                                                            "\${formatCurrency(value: \${percentOf(amount: \${/total}, percent: \${/tipPercent})}, currency: 'GBP')} on \${formatCurrency(value: \${/total}, currency: 'GBP')}"
                                                    ),
                                                "returnType" to "string",
                                            )
                                    ),
                            )
                        ),
                )
            val surface = controller.start()
            setContent { MaterialTheme { A2uiTestSurface(surface) } }

            onNodeWithText("£2.40 on £24.00").assertExists()
        } finally {
            Locale.setDefault(previousLocale)
        }
    }

    private object UnusedExecutionContext : A2uiExecutionContext {
        override val dataPath: A2uiDataPath = A2uiDataPath("/")

        override fun resolveValue(path: A2uiDataPath): Any? = null

        override fun executeFunction(name: String, args: Map<String, Any>): Any? = null

        override fun evaluatePayload(payload: Any?): Any? = payload

        override fun <T : Any> getOrCreateFunctionScopedCache(
            functionDefinition: A2uiFunctionDefinition,
            factory: () -> T,
        ): T = factory()
    }
}
