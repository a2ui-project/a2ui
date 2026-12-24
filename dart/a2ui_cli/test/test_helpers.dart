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

import 'dart:io';

import 'package:path/path.dart' as p;

/// Walks up from [Directory.current] to locate the A2UI repository root.
String findRepoRoot() {
  Directory dir = Directory.current;
  while (!File(p.join(dir.path, 'pubspec.yaml')).existsSync() ||
      !Directory(p.join(dir.path, 'specification')).existsSync()) {
    final Directory parent = dir.parent;
    if (parent.path == dir.path) break;
    dir = parent;
  }
  return dir.path;
}

/// The `dart` CLI executable (`Platform.resolvedExecutable` when running under
/// `dart`, or locating `dart-sdk/bin/dart` when running under `flutter_tester`).
String get dartExecutable {
  final String exe = Platform.resolvedExecutable;
  final String name = p.basename(exe);
  if (name == 'dart' || name == 'dart.exe') return exe;
  final dartBin = Platform.isWindows ? 'dart.exe' : 'dart';
  for (
    Directory dir = File(exe).parent;
    dir.parent.path != dir.path;
    dir = dir.parent
  ) {
    final candidate = File(p.join(dir.path, 'dart-sdk', 'bin', dartBin));
    if (candidate.existsSync()) return candidate.path;
  }
  return dartBin;
}

/// A sink whose writes throw, to make a command fail with an exception the
/// CLI does not expect.
final class ThrowingSink implements StringSink {
  final Error _error;

  ThrowingSink([Error? error]) : _error = error ?? StateError('sink is broken');

  @override
  void write(Object? object) => throw _error;

  @override
  void writeAll(Iterable<Object?> objects, [String separator = '']) =>
      throw _error;

  @override
  void writeCharCode(int charCode) => throw _error;

  @override
  void writeln([Object? object = '']) => throw _error;
}
