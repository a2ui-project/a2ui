// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import 'dart:async';

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_flutter/a2ui_flutter.dart';
import 'package:a2ui_flutter/basic_catalog.dart';
import 'package:json_schema_builder/json_schema_builder.dart';

import 'package:shared_ui/shared_ui.dart';

/// The catalog this chat renders: a few components of the A2UI basic catalog
/// and [mdCarousel], under an id of its own.
const String chatCatalogId =
    'https://a2ui.org/samples/simple_chat/catalog.json';

/// The basic components the model may use. Text and layout are enough for
/// the questions it asks; the carousel does the rest.
const List<String> _basicComponents = ['Text', 'Column', 'Row', 'Button'];

/// How the model uses the chat's UI, added to the system prompt before the
/// agent SDK's description of the catalog.
const String uiInstructions = '''
# Generated UI

Your answers are Markdown. Besides Markdown, you can add UI to an answer with
A2UI, as described below. Use it in two places only:

- When you ask a question whose answers are a few short options, follow the
  question with a Row of Buttons, one per option, so the user can tap one
  instead of typing. A Button's child is a Text with the option, and its
  action is Event("answer", userMessage=<the option>), so a tap is sent as if
  the user typed the option. The user may still type something else.
- When you recommend products, follow your text with an MdCarousel, one card
  per product. The card's title is the product name. Its markdown is a few
  lines: the price, the two or three characteristics that matter to this user,
  and a link to the product's landing page. Set selected=\$/selected and
  onSelect=Event("select", {product: \$/selected}, userMessage=\$/selected),
  so pressing Select sends the product name as the user's message.

Each surface has an id that is new in the conversation, like surface("q1"),
surface("q2") or surface("products"), and comes after the text it belongs to.
Keep what you write in UI out of the text: do not repeat the options or the
products in Markdown.
''';

/// The prototype's carousel of Markdown cards as an A2UI component.
///
/// Pressing Select on a card writes its title to the `selected` path, then
/// fires `onSelect`, whose context and userMessage can read that path.
final ComponentImplementation mdCarousel = ComponentImplementation(
  name: 'MdCarousel',
  schema: Schema.object(
    description:
        'A horizontally scrolling row of cards, each a title above Markdown '
        'and a Select button. Shows a few options, such as recommended '
        'products, side by side.',
    properties: {
      'items': Schema.list(
        description: 'The cards, in order. Titles are unique.',
        items: Schema.object(
          properties: {
            'title': Schema.string(description: 'The name above the card.'),
            'markdown': Schema.string(
              description: 'The Markdown of the card: a few short lines.',
            ),
          },
          required: ['title', 'markdown'],
        ),
      ),
      'selected': CommonSchemasV1.dynamicString,
      'onSelect': Schema.fromMap({r'$ref': r'common_types.json#/$defs/Action'}),
    },
    required: ['items', 'onSelect'],
  ),
  builder: (context, node, props, buildChild) {
    final WritableBinding<Object?>? selected = props.writable('selected');
    final NodeAction? onSelect = props.action('onSelect');
    return MdCarouselView(
      items: [
        for (final item in props.list('items'))
          if (item is Map<String, Object?>)
            (title: '${item['title']}', markdown: '${item['markdown'] ?? ''}'),
      ],
      onSelect: onSelect == null
          ? null
          : (item) {
              selected?.set(item.title);
              unawaited(onSelect());
            },
    );
  },
);

/// The chat's catalog. [openUrl] opens the links of its components.
CatalogImplementation chatCatalog({OpenUrlCallback? openUrl}) =>
    basicCatalog(openUrl: openUrl).derive(
      catalogId: chatCatalogId,
      components: _basicComponents,
      addComponents: [mdCarousel],
      functions: const [],
    );

/// The A2UI side of the chat: the catalog the app renders, the prompt that
/// teaches the model to write for it, and an [AnswerUi] per answer.
///
/// The app is both the agent and the renderer, so the agent SDK reads the
/// model's answers and the Flutter renderer shows them in one process.
class ChatA2ui {
  ChatA2ui({OpenUrlCallback? openUrl})
    : catalog = chatCatalog(openUrl: openUrl) {
    _agent =
        A2uiGenerator(
          catalogs: [CatalogConfig(catalog)],
          inferenceFormatFactory: const ExpressFormatFactory(),
        ).createProcessor(
          A2uiRendererCapabilities.forCatalogIds([
            chatCatalogId,
          ], version: A2uiProtocolVersion.v1_0),
        );
  }

  final CatalogImplementation catalog;

  late final A2uiRequestProcessor _agent;

  /// The agent SDK's description of the catalog and of the A2UI Express
  /// format, for the system prompt.
  String get promptSnippet => _agent.promptSnippet;

  /// The UI of a new answer. [onAction] gets what the user does on it.
  AnswerUi newAnswer({required void Function(A2uiRendererAction) onAction}) =>
      AnswerUi._(this, onAction);
}

/// The text and surfaces of one answer, read from the answer as it streams.
///
/// The answer is Markdown with `<a2ui>` blocks in A2UI Express. The text
/// between the blocks and the surface each block creates come out as [parts],
/// in the order the model wrote them.
class AnswerUi {
  AnswerUi._(this._a2ui, this._onAction) {
    _open();
  }

  final ChatA2ui _a2ui;
  final void Function(A2uiRendererAction) _onAction;

  late MessageProcessor<ComponentImplementation> _renderer;
  late StreamedAnswer<ComponentImplementation> _answer;

  /// The answer text read so far.
  String _read = '';

  /// The parts of the answer so far: text, surfaces, and an error where a
  /// block could not be shown.
  List<AnswerPart<ComponentImplementation>> get parts => _answer.parts;

  void _open() {
    // Each answer has a renderer of its own, so its surfaces keep working
    // after later answers, and an id reused by mistake clashes with nothing.
    // Relaxed validation lets a surface show while its block is still
    // streaming in.
    _renderer = MessageProcessor(
      catalogs: [_a2ui.catalog],
      defaultVersion: A2uiProtocolVersion.v1_0,
      validationConfig: ValidationConfig.relaxed,
      onAction: _onAction,
    );
    _answer = StreamedAnswer(_a2ui._agent, renderer: _renderer);
    _read = '';
  }

  /// Reads [text], the whole answer so far.
  ///
  /// Usually [text] extends what was read, and only the new end is read. A
  /// resumed answer may have been joined to its first part differently than
  /// it was read; then the answer is read again from the start.
  void sync(String text) {
    if (!text.startsWith(_read)) {
      _renderer.dispose();
      _open();
    }
    if (text.length > _read.length) {
      _answer.feed(text.substring(_read.length));
      _read = text;
    }
  }

  /// Reads the end of the answer. A block left open is reported as an error
  /// part.
  void close() => _answer.close();

  void dispose() => _renderer.dispose();
}
