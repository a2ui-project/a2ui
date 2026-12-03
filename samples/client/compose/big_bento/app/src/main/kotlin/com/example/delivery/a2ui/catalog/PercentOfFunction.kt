/*
 * Copyright 2024 Google LLC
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

import androidx.a2ui.model.catalog.A2uiFunction
import androidx.a2ui.model.catalog.A2uiFunctionDefinition
import androidx.a2ui.model.catalog.A2uiFunctionReturnType
import androidx.a2ui.model.catalog.functions.A2uiFunctionArgParser
import androidx.a2ui.model.protocol.A2uiExecutionContext
import androidx.a2ui.model.schema.A2uiObjectSchema
import androidx.a2ui.model.schema.commontypes.A2uiDynamicNumberSchema

object PercentOfFunction : A2uiFunction {
    override val definition =
        object : A2uiFunctionDefinition {
            override val name = "percentOf"
            override val description =
                "Returns percent% of amount. Use it for tips and discounts. Never compute these yourself."
            override val returnType = A2uiFunctionReturnType.NUMBER
            override val argumentSchema =
                A2uiObjectSchema(
                    properties =
                        mapOf(
                            "amount" to A2uiDynamicNumberSchema("The base amount."),
                            "percent" to
                                A2uiDynamicNumberSchema(
                                    "The percentage to take (e.g. 10 for 10%)."
                                ),
                        ),
                    required = setOf("amount", "percent"),
                    isAdditionalPropertiesAllowed = false,
                )
        }

    override fun execute(
        args: Map<String, Any>,
        executionContext: A2uiExecutionContext
    ): Any? {
        val amount = A2uiFunctionArgParser.getDoubleArg(args, "amount")
        val percent = A2uiFunctionArgParser.getDoubleArg(args, "percent")
        return amount * percent / 100
    }
}
