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

package com.example.delivery.chat

import android.app.Application
import android.os.Looper
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewmodel.MutableCreationExtras
import com.google.common.truth.Truth.assertThat
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

/** Tests the view model that the app's factory creates. */
@RunWith(RobolectricTestRunner::class)
class ChatViewModelTest {
    private val application: Application = RuntimeEnvironment.getApplication()
    private val stores = mutableListOf<ViewModelStore>()

    @After
    fun clearViewModels() {
        stores.forEach { it.clear() }
    }

    @Test
    fun holdErrors_isOffAgainAfterARerunOfTheApp() {
        val firstRun = createViewModel()
        firstRun.demoAids.setHoldErrors(true)
        assertThat(firstRun.state().holdErrors).isTrue()

        val rerun = createViewModel()

        assertThat(rerun.state().holdErrors).isFalse()
    }

    @Test
    fun priorityTier_isOffUntilItIsTurnedOn_andStaysOnAfterARerun() {
        val firstRun = createViewModel()
        assertThat(firstRun.state().usePriorityTier).isFalse()

        firstRun.saveApiKey("key", usePriorityTier = true)

        assertThat(firstRun.state().usePriorityTier).isTrue()
        assertThat(createViewModel().state().usePriorityTier).isTrue()
    }

    /** The state of the screen, once the view model's coroutines have run. */
    private fun ChatViewModel.state(): ChatUiState {
        shadowOf(Looper.getMainLooper()).idle()
        return uiState.value
    }

    /** Creates the view model as a new run of the app does. */
    private fun createViewModel(): ChatViewModel {
        val store = ViewModelStore().also { stores += it }
        val extras = MutableCreationExtras().apply { set(APPLICATION_KEY, application) }
        return ViewModelProvider.create(store, ChatViewModel.Factory, extras)[ChatViewModel::class]
    }
}
