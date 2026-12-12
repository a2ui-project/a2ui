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

/// The frame of a chat page: the messages, with the input under them.
///
/// The column is centered and capped in width, so that lines stay readable on
/// a wide window.
class ChatLayout extends StatelessWidget {
  const ChatLayout({
    super.key,
    required this.messages,
    required this.input,
    this.maxWidth = 800,
  });

  /// What the conversation shows, oldest first.
  final List<Widget> messages;

  /// Shown under the messages, such as a [ChatInputPane].
  final Widget input;

  final double maxWidth;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: maxWidth),
          child: Column(
            children: [
              Expanded(
                // Reversed, so the list stays pinned to the newest message as
                // it grows.
                child: ListView(
                  reverse: true,
                  padding: const EdgeInsets.all(16),
                  children: messages.reversed.toList(),
                ),
              ),
              input,
            ],
          ),
        ),
      ),
    );
  }
}
