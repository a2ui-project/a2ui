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

package com.example.delivery.order

import androidx.a2ui.model.protocol.A2uiClientEventMessage
import com.example.delivery.Brand
import com.google.common.truth.Truth.assertThat
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class DemoOrderStoreTest {
    private val context = RuntimeEnvironment.getApplication()
    private var now = Instant.parse("2026-12-01T19:10:00Z")

    private fun createStore() = DemoOrderStore(context, clock = { now })

    @Test
    fun order_isTheOrderOfTheTalk_whichTotalsTwentyFourPounds() {
        val order = createStore().current

        assertThat(order.id).isEqualTo("4821")
        assertThat(order.restaurant).isEqualTo("Fry Me to the Moon")
        assertThat(order.items.map { it.name })
            .containsExactly(
                "Cod & chips bento",
                "Mushy peas",
                "Battered sausage",
                "Curry sauce",
                "Can of Vimto",
            )
            .inOrder()
        assertThat(order.items.sumOf { it.price * it.qty }).isEqualTo(24.0)
        assertThat(order.total).isEqualTo(24.0)
        assertThat(order.totalText).isEqualTo("£24.00")
        assertThat(order.status).isEqualTo(DemoOrder.StatusPreparing)
        assertThat(order.address).isEqualTo(DemoOrder.Address("221B Baker Street", "London", "NW1 6XE"))
        assertThat(order.tipPercent).isNull()
    }

    @Test
    fun reset_restoresTheOrder_andStopsTheDeliveryClock() {
        val store = createStore()
        store.startClock()
        store.updateStatus(DemoOrder.StatusDelivered)
        store.updateAddress("10 Downing Street", "SW1A 2AA")
        store.updateTipPercent(10)
        now += Duration.ofHours(1)

        store.reset()

        assertThat(store.current).isEqualTo(DemoOrder())
        assertThat(store.etaAt).isNull()
        // Also after a re-run of the app.
        assertThat(createStore().etaAt).isNull()
    }

    @Test
    fun firstRun_hasNoEta_asAfterAReset() {
        assertThat(createStore().etaAt).isNull()
    }

    @Test
    fun startClock_makesTheOrderDueADeliveryTimeLater_howeverLongAgoTheResetWas() {
        val store = createStore()
        store.reset()
        // The order was reset some minutes before the first prompt.
        now += Duration.ofMinutes(10)

        val etaAt = store.startClock()

        assertThat(etaAt).isEqualTo(now + Duration.ofMinutes(34))
        assertThat(store.etaAt).isEqualTo(etaAt)
    }

    @Test
    fun startClock_whileTheClockRuns_keepsTheEta() {
        val store = createStore()
        val etaAt = store.startClock()
        now += Duration.ofMinutes(5)

        assertThat(store.startClock()).isEqualTo(etaAt)
        // The time of the caller only counts when the clock starts.
        assertThat(store.startClock(now + Duration.ofHours(1))).isEqualTo(etaAt)
        assertThat(store.etaAt).isEqualTo(etaAt)
    }

    @Test
    fun startClock_countsFromTheTimeOfTheCaller() {
        val store = createStore()
        val turnSentAt = now + Duration.ofSeconds(7)

        assertThat(store.startClock(turnSentAt)).isEqualTo(turnSentAt + Duration.ofMinutes(34))
    }

    @Test
    fun orderAndEta_surviveAReRunOfTheApp() {
        val store = createStore()
        store.updateStatus(DemoOrder.StatusOnItsWay)
        store.updateAddress("10 Downing Street", "SW1A 2AA")
        store.updateTipPercent(15)
        val etaAt = store.startClock()
        now += Duration.ofMinutes(5)

        val rerun = createStore()

        assertThat(rerun.current.status).isEqualTo(DemoOrder.StatusOnItsWay)
        assertThat(rerun.current.address.line1).isEqualTo("10 Downing Street")
        assertThat(rerun.current.address.postcode).isEqualTo("SW1A 2AA")
        assertThat(rerun.current.address.city).isEqualTo("London")
        assertThat(rerun.current.tipPercent).isEqualTo(15)
        // The ETA is real: it doesn't move with the re-run, or with the turns after it.
        assertThat(rerun.etaAt).isEqualTo(etaAt)
        assertThat(rerun.startClock()).isEqualTo(etaAt)
    }

    @Test
    fun arriveNow_makesTheOrderDueNow_alsoAfterAReRun() {
        val store = createStore()
        now += Duration.ofMinutes(10)

        store.arriveNow()

        assertThat(store.etaAt).isEqualTo(now)
        assertThat(createStore().etaAt).isEqualTo(now)
    }

    @Test
    fun arriveNow_beforeTheClockStarts_makesTheOrderDueNow_andLaterTurnsKeepThat() {
        val store = createStore()
        store.reset()

        store.arriveNow()
        now += Duration.ofMinutes(3)

        assertThat(store.startClock()).isEqualTo(now - Duration.ofMinutes(3))
    }
}

@RunWith(RobolectricTestRunner::class)
class AppContextTest {
    private val now = Instant.parse("2026-12-01T19:14:00Z")
    private val etaAt = now.plusSeconds(2040)

    private fun render(order: DemoOrder = DemoOrder(), etaAt: Instant = this.etaAt) =
        AppContext.render(order, etaAt, now, ZoneOffset.UTC)

    private fun String.json() =
        Json.parseToJsonElement(removePrefix("<app-context>\n").removeSuffix("\n</app-context>"))
            .jsonObject

    @Test
    fun render_isTheOrderWithItsStatusLabelAndEta_andTheTimeNow() {
        val block = render()

        assertThat(block).startsWith("<app-context>\n{\"order\":{\"id\":\"4821\",")
        assertThat(block).endsWith("\n</app-context>")
        val context = block.json()
        assertThat(context.keys).containsExactly("order", "now").inOrder()
        assertThat(context.getValue("now").jsonPrimitive.content).isEqualTo("2026-12-01T19:14:00")
        val order = context.getValue("order").jsonObject
        assertThat(order.keys)
            .containsExactly(
                "id",
                "restaurant",
                "items",
                "total",
                "totalText",
                "currency",
                "status",
                "address",
                "tipPercent",
                "statusLabel",
                "eta",
            )
            .inOrder()
        assertThat(order.getValue("items").jsonArray[0].toString())
            .isEqualTo("""{"name":"Cod & chips bento","qty":1,"price":12.5,"priceText":"£12.50"}""")
        assertThat(order.getValue("tipPercent")).isEqualTo(JsonNull)
        assertThat(order.getValue("statusLabel").jsonPrimitive.content)
            .isEqualTo(Brand.statusLabel(DemoOrder.StatusPreparing))
        assertThat(order.getValue("eta").toString())
            .isEqualTo("""{"seconds":2040,"minutes":34,"clock":"19:48"}""")
    }

    @Test
    fun render_followsTheOrder() {
        val order =
            DemoOrder(
                status = DemoOrder.StatusOnItsWay,
                address = DemoOrder.Address(line1 = "10 Downing Street", postcode = "SW1A 2AA"),
                tipPercent = 10,
            )

        val context = render(order).json().getValue("order").jsonObject

        assertThat(context.getValue("statusLabel").jsonPrimitive.content)
            .isEqualTo(Brand.statusLabel(DemoOrder.StatusOnItsWay))
        assertThat(context.getValue("tipPercent").jsonPrimitive.int).isEqualTo(10)
        assertThat(context.getValue("address").jsonObject.getValue("line1").jsonPrimitive.content)
            .isEqualTo("10 Downing Street")
    }

    @Test
    fun render_roundsTheMinutesUp_asTheCountdownDoes() {
        val eta = render(etaAt = now.plusSeconds(61)).json().getValue("order").jsonObject.getValue("eta")

        assertThat(eta.jsonObject.getValue("seconds").jsonPrimitive.long).isEqualTo(61)
        assertThat(eta.jsonObject.getValue("minutes").jsonPrimitive.long).isEqualTo(2)
    }

    @Test
    fun render_orderIsDue_hasNoTimeLeft() {
        val eta = render(etaAt = now.minusSeconds(90)).json().getValue("order").jsonObject.getValue("eta")

        assertThat(eta.toString()).isEqualTo("""{"seconds":0,"minutes":0,"clock":"19:12"}""")
    }

    @Test
    fun prepend_putsTheBlockFirst_andStripRemovesIt() {
        val turn = AppContext.prepend(render(), "Where's my order?")

        assertThat(turn).startsWith("<app-context>\n")
        assertThat(turn).endsWith("</app-context>\nWhere's my order?")
        assertThat(AppContext.strip(turn)).isEqualTo("Where's my order?")
        assertThat(AppContext.strip("Where's my order?")).isEqualTo("Where's my order?")
        // A turn never has two blocks.
        assertThat(AppContext.prepend(render(), turn)).isEqualTo(turn)
    }
}

@RunWith(RobolectricTestRunner::class)
class DemoBackendTest {
    private val store = DemoOrderStore(RuntimeEnvironment.getApplication())
    private val backend = DemoBackend(store)

    private fun event(type: String, surfaceId: String, vararg context: Pair<String, Any?>) =
        A2uiClientEventMessage(
            type = type,
            surfaceId = surfaceId,
            componentId = "source",
            timestamp = 0,
            context = mapOf(*context),
        )

    @Test
    fun changeAddress_updatesTheAddress() {
        val event =
            event("changeAddress", "address-form", "line1" to " 10 Downing Street ", "postcode" to "SW1A 2AA")

        assertThat(backend.apply(event)).isTrue()

        assertThat(store.current.address)
            .isEqualTo(DemoOrder.Address("10 Downing Street", "London", "SW1A 2AA"))
    }

    @Test
    fun changeAddress_withoutAValue_keepsIt() {
        backend.apply(event("changeAddress", "address-form", "line1" to "", "postcode" to "SW1A 2AA"))

        assertThat(store.current.address)
            .isEqualTo(DemoOrder.Address("221B Baker Street", "London", "SW1A 2AA"))
    }

    @Test
    fun addTip_setsTheTip() {
        assertThat(backend.apply(event("addTip", "tip", "percent" to 12.4, "amount" to 2.976))).isTrue()

        assertThat(store.current.tipPercent).isEqualTo(12)
    }

    @Test
    fun arrived_setsTheStatusToDelivered() {
        assertThat(backend.apply(event("arrived", "countdown"))).isTrue()

        assertThat(store.current.status).isEqualTo(DemoOrder.StatusDelivered)
    }

    @Test
    fun arrivedAgain_fromTheSameSurface_isDropped_untilANewChat() {
        assertThat(backend.apply(event("arrived", "countdown"))).isTrue()

        assertThat(backend.apply(event("arrived", "countdown"))).isFalse()

        backend.startNewChat()
        assertThat(backend.apply(event("arrived", "countdown"))).isTrue()
    }

    @Test
    fun timeUpAfterAnAnswer_isDropped() {
        assertThat(backend.apply(event("answer", "quiz", "answer" to listOf("The bell")))).isTrue()

        assertThat(backend.apply(event("timeUp", "quiz"))).isFalse()
    }

    @Test
    fun answerAfterTimeUp_isDropped() {
        assertThat(backend.apply(event("timeUp", "quiz"))).isTrue()

        assertThat(backend.apply(event("answer", "quiz", "answer" to listOf("The bell")))).isFalse()
    }

    @Test
    fun anotherRound_inANewSurface_endsWithItsOwnAnswerOrTimeUp() {
        backend.apply(event("answer", "quiz"))
        backend.apply(event("timeUp", "quiz"))

        assertThat(backend.apply(event("nextRound", "quiz"))).isTrue()

        assertThat(backend.apply(event("timeUp", "quiz-2"))).isTrue()
        assertThat(backend.apply(event("answer", "quiz-2"))).isFalse()
        // The first round's surface stays settled.
        assertThat(backend.apply(event("timeUp", "quiz"))).isFalse()
    }

    @Test
    fun timeUp_fromAnotherSurfaceOrANewChat_isSent() {
        backend.apply(event("answer", "quiz"))

        assertThat(backend.apply(event("timeUp", "another-quiz"))).isTrue()
        backend.startNewChat()
        assertThat(backend.apply(event("timeUp", "quiz"))).isTrue()
    }

    @Test
    fun otherEvents_areSent_andLeaveTheOrderAlone() {
        assertThat(backend.apply(event("changeDeliveryTime", "later", "slot" to "20:30"))).isTrue()

        assertThat(store.current).isEqualTo(DemoOrder())
    }
}
