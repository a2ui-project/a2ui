# Big Bento: Jetpack Compose UI with a Gemini agent

A sample Android app for the
[Jetpack Compose A2UI renderer](https://developer.android.com/develop/ui/compose/agentic).

Big Bento is a food delivery app, and this is its **Help** tab. The support assistant, Ben, replies with UI instead of text: an order card, an address form that validates as you type, a live countdown to the order's arrival, a tip slider, and a pub quiz. Ben is a Gemini model. Its replies carry [A2UI](https://a2ui.org/) v0.9 messages, and the app renders them as Jetpack Compose UI with `androidx.compose.material3:material3-a2ui`.

The app is the demo of the talk "Make your agent speak native UI with the Jetpack Compose A2UI Renderer" (Droidcon London 2026).

## What it shows

| In the app                                                                              | In the code                                                                                                                                     |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| The agent's replies render as Compose UI, progressively, while they stream in           | `createCatalog` in [`ChatCatalog.kt`][catalog], the processor in [`ChatViewModel.kt`][viewmodel], `A2uiSurface` in [`MessageList.kt`][messages] |
| The agent changes a value in a UI that is already on screen                             | The `updateDataModel` message that **Kitchen: on its way** sends, in [`DemoAids.kt`][aids]                                                      |
| The user's actions and the renderer's errors go back to the agent, which repairs its UI | `outboundEvents` in [`ChatViewModel.kt`][viewmodel], and [`ChatSession.kt`][session]                                                            |
| The button of the app's design system replaces the Material button of the Basic Catalog | [`BentoButtonComponent.kt`][button]                                                                                                             |
| A component of the app's own, in a catalog of the app's own                             | [`CountdownComponent.kt`][countdown], and `createCatalog`                                                                                       |
| A function of the app's own, which computes the tip on the device                       | [`PercentOfFunction.kt`][percentof]                                                                                                             |
| The agent learns the catalog from the schema that the catalog generates                 | `toJsonSchemaString()` in [`SystemInstruction.kt`][instruction]                                                                                 |
| A component in Android Studio's preview, from A2UI JSON, without a model                | [`CountdownComponentPreview.kt`][preview]                                                                                                       |
| A component in a unit test                                                              | [`CountdownComponentTest.kt`][test]                                                                                                             |
| Images, video and audio with the libraries that the app already uses                    | The Coil and Media3 renderers in [`ChatCatalog.kt`][catalog]                                                                                    |

## Prerequisites

- Android Studio, or JDK 21 and the Android SDK with platform 37.1
- A device or an emulator with Android 8.0 (API level 26) or later
- A [Gemini API key](https://aistudio.google.com/apikey)

## Running

1. Open this directory in Android Studio and run `app`, or install the app from the command line:

   ```bash
   ./gradlew :app:installDebug
   ```

2. Enter your Gemini API key when the app asks for it. To change it later, open **⋮ > Settings**.

3. Optional: the order is in pounds. Set the app's locale to British English, so that the amounts read "£2.40":

   ```bash
   adb shell cmd locale set-app-locales com.example.delivery --locales en-GB
   ```

The app calls the Gemini API from the device, and stores your key on the device in plain text. That keeps the sample to one app. A production app talks to an agent on a server, and has no API key in it.

## Things to try

The empty chat suggests five prompts. Under each reply, **Show A2UI JSON** shows the messages that the agent sent.

1. **Where's my order?** The agent replies with the order card. Then:
   - **⋮ > Replay last reply step by step** applies the messages of that reply one per tap: `createSurface`, `updateComponents`, `updateDataModel`.
   - **⋮ > Kitchen: on its way** changes the status in the card. Plain code sends one `updateDataModel` message, as the backend of an agent would. No model is involved, and only the text that is bound to that value changes.
2. **Change the delivery address.** The fields of the form are bound to the data model, and the postcode is checked on the device as you type. Submitting the form sends an action to the agent, with the values of the fields. Tap its chip in the chat to read it.
3. **Show a live countdown until my order arrives. Use a Countdown component.** `Countdown` is the app's own component. **⋮ > Kitchen: arrived early** sets its seconds to zero. The component then dispatches its `onFinished` action, and the agent answers it.
4. **Add a tip.** The amount changes while you drag the slider. The app's `percentOf` function computes it on the device, inside the `formatCurrency` function of the Basic Catalog.
5. **While I wait, run a London pub quiz!** The quiz uses `Countdown` again, as its timer.

To watch the agent correct itself, tick **⋮ > Hold errors**, and ask for a component that the catalog doesn't have:

```text
Let me rate the courier. Use a StarRating component.
```

The renderer reports the unknown component. The error shows in the chat as a chip, and waits there instead of going to the agent. Untick **Hold errors** to send it: the agent replies with a UI that uses components of the catalog. Without **Hold errors**, the app sends the error at once.

## How it works

The app has no agent on a server. It sends each turn to the Gemini Interactions API, with a system instruction that teaches the model A2UI and the app's catalog.

- [`GeminiAgent`][agent] sends a turn and streams the reply. Gemini keeps the history of the conversation.
- [`ChatSession`][session] is the conversation. It starts every turn with an `<app-context>` block: the order and the time, which the app computes and the model copies ([`AppContext`][context]). While a reply streams in, [`AgentReplyParser`][parser] finds the A2UI messages in it, and the session passes each one on as soon as it is complete.
- [`ChatViewModel`][viewmodel] connects the session to the renderer:

  ```kotlin
  private val catalog = createCatalog(application)
  private val processor = A2uiMessageProcessor(catalogs = listOf(catalog))
  private val parser = A2uiMessageParser()

  private val chat =
      ChatSession(
          // ...
          onA2uiMessage = { processor.processInput(parser, it) },
          surfaces = processor.activeSurfaces,
      )

  init {
      viewModelScope.launch(Dispatchers.Default) {
          processor.collectMessages()
      }
      viewModelScope.launch { processor.outboundEvents.collect { chat.sendClientMessage(it) } }
  }
  ```

  The agent's messages go to the processor, and the processor's surfaces to the chat. The user's actions and the renderer's errors come out of `outboundEvents`, and go to the agent.

- [`MessageList`][messages] shows the surfaces of each reply with `A2uiSurface`.
- [`DemoBackend`][backend] is the app's fake backend. It applies an action, such as a new address, to the order before the agent hears about it.

### The system instruction

`buildSystemInstruction` in [`SystemInstruction.kt`][instruction] puts the instruction together when the view model is created:

1. The rules for replies, in [`agent_instructions.md`](app/src/main/res/raw/agent_instructions.md).
2. The JSON schemas of the A2UI v0.9 messages.
3. The schema of the app's catalog. `catalog.toJsonSchemaString()` generates it from the catalog that renders, so the two can't differ.
4. Example replies, in [`agent_examples.md`](app/src/main/res/raw/agent_examples.md).

Words in double braces, such as `{{ASSISTANT}}`, come from [`Brand.kt`](app/src/main/kotlin/com/example/delivery/Brand.kt) and `strings.xml`. **⋮ > View system instruction** shows the result.

On a server, the [A2UI agent SDKs](https://a2ui.org/concepts/sdks/) generate the instructions and the schemas for an agent.

## The demo menu

| Item                               | What it does                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Kitchen: on its way**            | Sets the order's status, and updates `/order/statusLabel` of the order card in place                              |
| **Kitchen: arrived early**         | Makes the order due now, and sets `/etaSeconds` of the countdown to 0                                             |
| **Hold errors**                    | While it is ticked, the renderer's errors wait in the chat instead of going to the agent. Unticking it sends them |
| **Replay last reply slowly**       | Streams the last reply to a prompt again, 8 times slower, without the model                                       |
| **Replay last reply step by step** | Applies the A2UI messages of that reply one per tap of **Next message**                                           |
| **View system instruction**        | Shows the instruction, with a search                                                                              |
| **Reset demo order**               | Restores the order, and clears the chat. The order is due 34 minutes after the next prompt                        |
| **Settings**                       | The Gemini API key, and the **Priority tier** switch                                                              |

What the two kitchen items send shows in the chat as a chip, such as **Code: updateDataModel · /order/statusLabel**. They need the order card or the countdown in the chat, and say so if it isn't there.

The **Priority tier** switch in **Settings** is off until you turn it on. With it on, each request asks for the [Priority tier](https://aistudio.google.com/docs/priority-inference) of the Gemini API (`"service_tier": "priority"`), which fails less often when the model is in high demand. That tier costs more than the standard tier, and has rate limits of its own.

## Tests

```bash
./gradlew :app:testDebugUnitTest
```

The unit tests run on the JVM with Robolectric. They need no device, no network and no API key. [`AgentExamplesTest`](app/src/test/kotlin/com/example/delivery/a2ui/AgentExamplesTest.kt) renders every example reply of the system instruction with the app's catalog. `BentoButtonComponentTest`, `CountdownComponentTest` and `PercentOfFunctionTest`, in [`a2ui/catalog`](app/src/test/kotlin/com/example/delivery/a2ui/catalog), test the app's own button, component and function with `androidx.a2ui.compose:compose-ui-testing`.

## Versions

|                          |                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| A2UI renderer            | `androidx.compose.material3:material3-a2ui:1.0.0-alpha03`                                                                  |
| A2UI testing and preview | `androidx.a2ui.compose:compose-ui-testing:1.0.0-alpha03`, `androidx.a2ui.compose:compose-ui-tooling-preview:1.0.0-alpha03` |
| A2UI protocol            | v0.9                                                                                                                       |
| Compose                  | UI 1.13.0, Material 3 1.5.0                                                                                                |
| Toolchain                | Kotlin 2.4.20, Android Gradle plugin 9.4.1, Gradle 9.8.0, JDK 21, compile SDK 37.1                                         |
| Model                    | `gemini-3.5-flash-lite`, with the Gemini Interactions API                                                                  |

[agent]: app/src/main/kotlin/com/example/delivery/chat/GeminiAgent.kt
[aids]: app/src/main/kotlin/com/example/delivery/chat/DemoAids.kt
[backend]: app/src/main/kotlin/com/example/delivery/order/DemoBackend.kt
[button]: app/src/main/kotlin/com/example/delivery/a2ui/catalog/BentoButtonComponent.kt
[catalog]: app/src/main/kotlin/com/example/delivery/a2ui/catalog/ChatCatalog.kt
[context]: app/src/main/kotlin/com/example/delivery/order/AppContext.kt
[countdown]: app/src/main/kotlin/com/example/delivery/a2ui/catalog/CountdownComponent.kt
[instruction]: app/src/main/kotlin/com/example/delivery/a2ui/SystemInstruction.kt
[messages]: app/src/main/kotlin/com/example/delivery/ui/MessageList.kt
[parser]: app/src/main/kotlin/com/example/delivery/a2ui/AgentReplyParser.kt
[percentof]: app/src/main/kotlin/com/example/delivery/a2ui/catalog/PercentOfFunction.kt
[preview]: app/src/main/kotlin/com/example/delivery/a2ui/catalog/CountdownComponentPreview.kt
[session]: app/src/main/kotlin/com/example/delivery/chat/ChatSession.kt
[test]: app/src/test/kotlin/com/example/delivery/a2ui/catalog/CountdownComponentTest.kt
[viewmodel]: app/src/main/kotlin/com/example/delivery/chat/ChatViewModel.kt
