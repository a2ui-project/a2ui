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

/// Ends a word, so a word that follows needs a space.
final RegExp _wordEnd = RegExp(r'[\p{L}\p{N}.,!?;:]$', unicode: true);

/// Starts a word.
final RegExp _wordStart = RegExp(r'^[\p{L}\p{N}]', unicode: true);

/// Appends a resumed answer to the [partial] it continues.
///
/// The continuation is a new model turn, and a turn often starts without the
/// space that would separate it from the last word of [partial], which would
/// run 'dedicated' and 'water' together. A pause in the middle of a word gets
/// a stray space instead, which is the less likely and less harmful mistake.
///
/// Getting both cases right would mean asking the model to start by repeating
/// the last word of [partial], then dropping the overlap from the stream. That
/// needs buffering until the repeated word has fully arrived, and a fallback
/// for when the model does not repeat it, which is more than these chats need.
String joinContinuation(String partial, String next) {
  final bool needsSpace =
      _wordEnd.hasMatch(partial) && _wordStart.hasMatch(next);
  return needsSpace ? '$partial $next' : '$partial$next';
}
