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

export 'src/analyzer/catalog_analyzer.dart';
export 'src/analyzer/catalog_lint.dart';
export 'src/analyzer/catalog_reader.dart';
export 'src/analyzer/types.dart';
export 'src/cli.dart';
export 'src/commands/codegen_command.dart';
export 'src/commands/lint_command.dart';
export 'src/commands/verify_command.dart'
    show VerifyClientCommand, VerifyCommand;
export 'src/emitters/python/python_emitter.dart';
export 'src/emitters/python/type_mapper.dart';
export 'src/verifier/a2a_verifier_server.dart' show A2aVerifierServer;
export 'src/verifier/envelope_matcher.dart'
    show
        matchJson,
        matchOutboundEnvelopes,
        matchRendererDataModel,
        matchRendererError;
export 'src/verifier/inbound_schema_validator.dart'
    show InboundSchemaValidator, isValidIso8601Timestamp;
export 'src/verifier/verifier_case.dart'
    show
        HandshakeCheckResult,
        HandshakeCheckStatus,
        UnexpectedEnvelopeRecord,
        VerifierBundle,
        VerifierCase,
        VerifierCaseKind,
        VerifierCaseResult,
        VerifierCaseStatus,
        VerifierErrorExpectation,
        VerifierMode,
        VerifierReport,
        VerifierSummary,
        VerifierTurn,
        VerifierUiOp,
        VerifierWirePart,
        a2uiMimeType,
        a2uiV1BasicCatalogId,
        a2uiV1ExtensionUri,
        verifierProtocolVersion;
export 'src/verifier/verifier_engine.dart'
    show InboundA2aMessage, InboundA2uiPart, VerifierEngine, VerifierReply;
export 'src/verifier/verifier_loader.dart'
    show
        defaultVerifierBundle,
        loadVerifierBundleFromDirectory,
        loadVerifierCases,
        normalizeJsonValue,
        normalizeWhitespace,
        selectVerifierCases,
        verifierBundleSourcePaths;
export 'src/verifier/verifier_report.dart'
    show
        formatVerifierReportSummary,
        writeVerifierManifestJsonl,
        writeVerifierReportJson;
