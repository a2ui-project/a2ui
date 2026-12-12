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

import 'package:material_ui/material_ui.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'open_link.dart';

/// Whether the user interrupted an answer, and whether it can still resume.
enum Interruption {
  /// The answer is not interrupted.
  none,

  /// The user paused the answer, and can still resume it.
  paused,

  /// The user stopped the answer for good.
  stopped,
}

/// One message of a chat, in a rounded bubble.
///
/// A message from the user sits on the right and shows its text as typed. A
/// message from the model sits on the left and renders its text as Markdown,
/// with tappable links and images. An answer the user interrupted is marked
/// 'Paused' while it can still be resumed, and 'Stopped' after that.
class MessageBubble extends StatelessWidget {
  const MessageBubble({
    super.key,
    required this.text,
    required this.isUser,
    this.interruption = Interruption.none,
  });

  final String text;

  /// Whether the user wrote this message, rather than the model.
  final bool isUser;

  /// Whether the user interrupted this answer before it was finished.
  final Interruption interruption;

  @override
  Widget build(BuildContext context) {
    final ThemeData theme = Theme.of(context);

    return Align(
      alignment: isUser ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 4),
        padding: const EdgeInsets.all(12),
        constraints: const BoxConstraints(maxWidth: 600),
        decoration: BoxDecoration(
          color: isUser
              ? theme.colorScheme.primaryContainer
              : theme.colorScheme.surfaceContainerLow,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (isUser)
              SelectableText(text)
            else
              // Selectable through `SelectionArea` rather than
              // `MarkdownBody.selectable`, which takes over the gestures that
              // `onTapLink` needs.
              SelectionArea(
                // TODO(flutter_markdown_plus#144): Remove
                // MaterialUiCompatibilityBridge once flutter_markdown_plus
                // migrates to package:material_ui.
                // ignore: deprecated_member_use
                child: MaterialUiCompatibilityBridge(
                  child: MarkdownBody(
                    data: text,
                    onTapLink: (text, href, title) => openLink(href),
                    imageBuilder: (uri, title, alt) =>
                        _MarkdownImage(uri: uri, alt: alt),
                  ),
                ),
              ),
            if (interruption != Interruption.none)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  interruption == Interruption.paused ? 'Paused' : 'Stopped',
                  style: theme.textTheme.labelSmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// A picture in an answer, such as the photo of a recommended product.
///
/// Kept narrower than the bubble so that it does not push the text out of
/// view, and replaced by its alt text when it cannot be loaded.
class _MarkdownImage extends StatelessWidget {
  const _MarkdownImage({required this.uri, required this.alt});

  final Uri uri;
  final String? alt;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 360),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(8),
          child: Image.network(
            uri.toString(),
            semanticLabel: alt,
            errorBuilder: (context, error, stackTrace) => Text(alt ?? ''),
          ),
        ),
      ),
    );
  }
}
