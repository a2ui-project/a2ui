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

package com.example.delivery

import com.example.delivery.order.DemoOrder
import com.google.common.truth.Truth.assertThat
import com.google.common.truth.Truth.assertWithMessage
import java.io.File
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class BrandTest {
    private val resources = RuntimeEnvironment.getApplication().resources

    /** Unit tests run in the app module's directory. */
    private val mainSources = File("src/main").walk().filter { it.isFile && it.extension in TextFiles }

    @Test
    fun appName_isOnlyInTheBrandSheet() {
        val appName = resources.getString(R.string.app_name)
        // Also catches the name in an identifier, such as a theme or a class.
        val pattern = Regex(appName.replace(" ", "\\s*"), RegexOption.IGNORE_CASE)

        val files = mainSources.filter { pattern.containsMatchIn(it.readText()) }.map { it.name }

        assertThat(files.toList()).containsExactly("strings.xml")
    }

    @Test
    fun assistantName_isOnlyInTheBrandSheet() {
        val assistant = resources.getString(R.string.brand_assistant)
        // The landmark of the quiz isn't the assistant.
        val pattern = Regex("(?<!Big )\\b$assistant\\b")

        val files = mainSources.filter { pattern.containsMatchIn(it.readText()) }.map { it.name }

        assertThat(files.toList()).containsExactly("strings.xml", "Brand.kt")
    }

    @Test
    fun brandWordsOfTheCode_areOnlyInBrandKt() {
        val words = listOf(Brand.ArrivalLine, Brand.CountdownLabel, Brand.Voice) + Brand.QuizDecoys

        for (word in words) {
            val files = mainSources.filter { word in it.readText() }.map { it.name }
            assertWithMessage(word).that(files.toList()).containsExactly("Brand.kt")
        }
    }

    @Test
    fun stringsThatTheUserSees_neverWriteAChimeAsASound() {
        val chime = Regex("\\b(${Brand.ChimeWords.joinToString("|")})\\b", RegexOption.IGNORE_CASE)
        val strings = File("src/main/res/values/strings.xml").readText()
        val brandWords =
            Brand.instructionTokens(resources).filterKeys { it != "{{CHIME_WORDS}}" }.values

        assertThat(chime.findAll(strings).map { it.value }.toList()).isEmpty()
        for (word in brandWords) assertWithMessage(word).that(chime.containsMatchIn(word)).isFalse()
    }

    @Test
    fun instructionTokens_fitInJsonStrings() {
        for ((token, value) in Brand.instructionTokens(resources)) {
            assertWithMessage(token).that(value).doesNotContain("\"")
            assertWithMessage(token).that(value).doesNotContain("\\")
        }
    }

    @Test
    fun statusLabel_hasALabelForEveryStatus() {
        assertThat(Brand.statusLabel(DemoOrder.StatusReceived)).isEqualTo("Order received")
        assertThat(Brand.statusLabel(DemoOrder.StatusPreparing)).isEqualTo("In the kitchen")
        assertThat(Brand.statusLabel(DemoOrder.StatusOnItsWay)).isEqualTo("On its way")
        assertThat(Brand.statusLabel(DemoOrder.StatusDelivered)).isEqualTo("Delivered")
    }

    private companion object {
        val TextFiles = setOf("kt", "xml", "md", "json")
    }
}
