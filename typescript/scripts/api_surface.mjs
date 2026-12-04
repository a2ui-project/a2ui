/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// Extracts the public API surface of a TypeScript package from its built
// `.d.ts` files and `package.json` `exports` using the TypeScript Compiler API.
//
// Usage:
//   node typescript/scripts/api_surface.mjs --dir <dts-dir> [--ts-root <repo>]
//
// Emits a JSON array of normalized symbol objects to stdout for consumption by
// `.github/scripts/api_surface.py`.

import fs from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const TS_VERSION_SEG_RE = /^(?:v\d+(?:_\d+)*|\d+\.\d+)$/;
const MOD_ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * Loads the `typescript` package from `searchRoots` or workspace ancestors.
 *
 * @param {Array<string>} [searchRoots] - Candidate workspace or node_modules roots.
 * @return {object} Loaded `typescript` compiler module.
 */
export function loadTypeScript(searchRoots = []) {
  const candidates = [];
  for (const root of [
    ...searchRoots,
    process.env.TS_NODE_MODULES_ROOT,
    process.cwd(),
    path.resolve(MOD_ROOT, '..', '..'),
    MOD_ROOT,
  ]) {
    if (!root) continue;
    let cur = path.resolve(root);
    for (let i = 0; i < 6; i++) {
      candidates.push(path.join(cur, 'package.json'));
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  const seen = new Set();
  for (const pkgPath of candidates) {
    if (seen.has(pkgPath) || !fs.existsSync(pkgPath)) continue;
    seen.add(pkgPath);
    try {
      const req = createRequire(pkgPath);
      return req('typescript');
    } catch {
      // Try next candidate root.
    }
  }
  const fallbackReq = createRequire(import.meta.url);
  return fallbackReq('typescript');
}

function normalizeWs(text) {
  return String(text || '')
    .trim()
    .replace(/\s+/g, ' ');
}

function stripDistPrefix(rawTarget) {
  let norm = String(rawTarget || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
  if (norm.startsWith('package/')) {
    norm = norm.slice('package/'.length);
  }
  if (norm.startsWith('dist/')) {
    norm = norm.slice('dist/'.length);
  }
  return norm;
}

function extractTypesTarget(entry) {
  if (!entry) return null;
  if (typeof entry === 'string') {
    return /\.d\.[cm]?ts$/.test(entry) ? entry : null;
  }
  if (typeof entry !== 'object') return null;
  if (typeof entry.types === 'string') return entry.types;
  if (entry.import) {
    const imp = extractTypesTarget(entry.import);
    if (imp) return imp;
  }
  if (entry.default) {
    const def = extractTypesTarget(entry.default);
    if (def) return def;
  }
  if (entry.require) {
    const req = extractTypesTarget(entry.require);
    if (req) return req;
  }
  return null;
}

function exportKeyToPrefix(exportKey) {
  if (!exportKey || exportKey === '.') return '';
  return exportKey.replace(/^\.\//, '').replace(/\/index$/, '');
}

function expandWildcardExport(prefix, targetPattern, dtsKeys) {
  const starIdx = targetPattern.indexOf('*');
  if (starIdx === -1) return [];
  const beforeStar = targetPattern.slice(0, starIdx);
  const afterStar = targetPattern.slice(starIdx + 1);
  const matched = [];
  for (const relPath of dtsKeys) {
    if (!relPath.startsWith(beforeStar) || !relPath.endsWith(afterStar)) {
      continue;
    }
    const captured = relPath.slice(beforeStar.length, relPath.length - afterStar.length);
    const expandedPrefix = prefix.includes('*') ? prefix.replace('*', captured) : prefix;
    matched.push({prefix: expandedPrefix, file: relPath});
  }
  return matched;
}

function inferFallbackPrefix(relPath) {
  let trimmed = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  for (const rootDir of ['src/', 'lib/']) {
    if (trimmed.startsWith(rootDir)) {
      trimmed = trimmed.slice(rootDir.length);
      break;
    }
  }
  const dirParts = trimmed.split('/').slice(0, -1);
  for (let idx = 0; idx < dirParts.length; idx++) {
    if (TS_VERSION_SEG_RE.test(dirParts[idx])) {
      return dirParts.slice(0, idx + 1).join('/');
    }
  }
  return '';
}

function resolveCandidateTarget(rawTarget, fileSet) {
  const noDot = String(rawTarget || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
  const stripped = stripDistPrefix(rawTarget);
  for (const cand of [stripped, noDot]) {
    if (cand && (cand.includes('*') || fileSet.has(cand))) {
      return cand;
    }
  }
  return stripped;
}

function resolveExportsEntrypoints(exportsMap, fileSet, dtsKeys) {
  const entries = [];
  // Keyed by (prefix, file): two subpaths may alias the same `.d.ts` file, and
  // each alias is a separate public entrypoint.
  const seen = new Set();
  const addEntry = entry => {
    const key = `${entry.prefix}\0${entry.file}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };
  for (const [key, rawTarget] of Object.entries(exportsMap)) {
    const target = extractTypesTarget(rawTarget);
    if (!target) continue;
    const normTarget = resolveCandidateTarget(target, fileSet);
    const prefix = exportKeyToPrefix(key);
    if (normTarget.includes('*')) {
      for (const hit of expandWildcardExport(prefix, normTarget, dtsKeys)) {
        addEntry(hit);
      }
    } else if (fileSet.has(normTarget)) {
      addEntry({prefix, file: normTarget});
    }
  }
  return entries;
}

/**
 * Resolves public `.d.ts` entrypoints and subpath prefixes for a tree.
 *
 * @param {object | null} pkgJson - Parsed `package.json`, if present.
 * @param {Array<string>} dtsKeys - Sorted normalized `.d.ts` paths.
 * @return {Array<{prefix: string, file: string}>} Resolved entrypoints.
 */
export function resolveEntrypoints(pkgJson, dtsKeys) {
  const fileSet = new Set(dtsKeys);
  if (pkgJson?.exports && typeof pkgJson.exports === 'object') {
    const fromExports = resolveExportsEntrypoints(pkgJson.exports, fileSet, dtsKeys);
    if (fromExports.length > 0) return fromExports;
  }

  for (const field of ['types', 'typings']) {
    if (typeof pkgJson?.[field] === 'string') {
      const target = resolveCandidateTarget(pkgJson[field], fileSet);
      if (fileSet.has(target)) return [{prefix: '', file: target}];
    }
  }

  const rootIndexes = dtsKeys.filter(
    p => p === 'index.d.ts' || p === 'src/index.d.ts' || p === 'lib/index.d.ts',
  );
  const versioned = dtsKeys.filter(p => inferFallbackPrefix(p) !== '');
  if (rootIndexes.length > 0 || versioned.length > 0) {
    const combined = [...new Set([...rootIndexes, ...versioned])].sort();
    return combined.map(file => ({prefix: inferFallbackPrefix(file), file}));
  }

  return dtsKeys.map(file => ({prefix: inferFallbackPrefix(file), file}));
}

function getTypeText(ts, typeNode, fallbackType, checker, enclosingDecl) {
  if (typeNode) {
    const sf = typeNode.getSourceFile();
    if (sf) return normalizeWs(typeNode.getText(sf));
  }
  if (fallbackType) {
    return normalizeWs(
      checker.typeToString(fallbackType, enclosingDecl, ts.TypeFormatFlags.NoTruncation),
    );
  }
  return 'any';
}

function extractParamInfo(ts, sig, checker) {
  const decl = sig.getDeclaration();
  // `sig.getParameters()` omits a leading `this` parameter, so drop it from the
  // AST list too to keep the positional fallback aligned.
  const astParams = (decl?.parameters || []).filter(
    p => !(ts.isIdentifier(p.name) && p.name.text === 'this'),
  );
  return sig.getParameters().map((paramSym, idx) => {
    const astParam = paramSym.valueDeclaration || astParams[idx];
    const isRest = Boolean(astParam?.dotDotDotToken);
    const isOptional =
      isRest ||
      Boolean(astParam?.questionToken) ||
      Boolean(astParam?.initializer) ||
      Boolean(astParam && checker.isOptionalParameter(astParam));
    const fallbackType = checker.getTypeOfSymbolAtLocation(paramSym, astParam || decl);
    const typeStr = getTypeText(ts, astParam?.type, fallbackType, checker, astParam || decl);
    return {
      name: paramSym.getName(),
      type_str: typeStr,
      optional: isOptional,
      kind: isRest ? 'rest' : 'positional',
    };
  });
}

function formatParams(params) {
  return params
    .map(p => {
      const rest = p.kind === 'rest' ? '...' : '';
      const opt = p.optional && p.kind !== 'rest' ? '?' : '';
      return `${rest}${p.name}${opt}: ${p.type_str}`;
    })
    .join(', ');
}

function formatTypeParams(decl) {
  const typeParams = decl?.typeParameters;
  if (!typeParams || typeParams.length === 0) return '';
  const sf = decl.getSourceFile();
  return `<${typeParams.map(tp => normalizeWs(tp.getText(sf))).join(', ')}>`;
}

function formatCallableSignature(ts, checker, name, sig, decl, prefixWord) {
  const params = extractParamInfo(ts, sig, checker);
  const retType = getTypeText(ts, decl?.type, sig.getReturnType(), checker, decl);
  const generics = formatTypeParams(decl);
  const retPart = retType ? `: ${retType}` : '';
  const lead = prefixWord ? `${prefixWord} ` : '';
  return {
    params,
    returnType: retType,
    signature: `${lead}${name}${generics}(${formatParams(params)})${retPart}`,
  };
}

function extractCallableRecord(
  ts,
  checker,
  fullName,
  kind,
  relFile,
  type,
  decls,
  {optional = false, lead = kind === 'function' ? 'function' : '', displayName = fullName} = {},
) {
  const callableType = optional ? checker.getNonNullableType(type) : type;
  const sigs = checker.getSignaturesOfType(callableType, ts.SignatureKind.Call);
  if (sigs.length === 0) {
    return null;
  }
  const optMark = optional ? '?' : '';
  if (sigs.length === 1) {
    const sig = sigs[0];
    const decl = sig.getDeclaration() || decls[0];
    const formatted = formatCallableSignature(
      ts,
      checker,
      `${displayName}${optMark}`,
      sig,
      decl,
      lead,
    );
    return {
      name: fullName,
      kind,
      signature: formatted.signature,
      file: relFile,
      params: formatted.params,
      return_type: formatted.returnType,
      value_type: null,
      readonly: false,
      optional,
    };
  }
  const formattedSigs = sigs
    .map(sig => {
      const decl = sig.getDeclaration() || decls[0];
      return formatCallableSignature(ts, checker, `${displayName}${optMark}`, sig, decl, lead)
        .signature;
    })
    .sort();
  return {
    name: fullName,
    kind,
    signature: [...new Set(formattedSigs)].join(' ; '),
    file: relFile,
    params: null,
    return_type: null,
    value_type: null,
    readonly: false,
    optional,
  };
}

function isPrivateMember(ts, memberSym, decls) {
  const name = memberSym.getName();
  if (name.startsWith('#') || name.startsWith('__#')) return true;
  if (!decls || decls.length === 0) return false;
  return decls.every(d => {
    if (d.name && ts.isPrivateIdentifier(d.name)) return true;
    const mods = ts.getCombinedModifierFlags(d);
    return Boolean(mods & ts.ModifierFlags.Private);
  });
}

/**
 * Extracts the public construct signatures of a class as one record.
 *
 * Classes without an explicit constructor report the implicit (or inherited)
 * signature, so adding a constructor with required parameters shows up as a
 * change. Returns `null` when every constructor is private.
 */
function extractConstructorRecord(ts, checker, resolved, clsDecl, containerName, relFile) {
  const ctorType = checker.getTypeOfSymbolAtLocation(resolved, clsDecl);
  const modifiersOf = sig => {
    const decl = sig.getDeclaration();
    return decl && ts.isConstructorDeclaration(decl) ? ts.getCombinedModifierFlags(decl) : 0;
  };
  const sigs = checker
    .getSignaturesOfType(ctorType, ts.SignatureKind.Construct)
    .filter(sig => !(modifiersOf(sig) & ts.ModifierFlags.Private));
  if (sigs.length === 0) return null;
  const name = `${containerName}.constructor`;
  const formatted = sigs.map(sig => {
    const params = extractParamInfo(ts, sig, checker);
    const lead = modifiersOf(sig) & ts.ModifierFlags.Protected ? 'protected ' : '';
    return {params, signature: `${lead}${name}(${formatParams(params)})`};
  });
  const single = formatted.length === 1;
  return {
    name,
    kind: 'constructor',
    signature: single
      ? formatted[0].signature
      : [...new Set(formatted.map(f => f.signature).sort())].join(' ; '),
    file: relFile,
    params: single ? formatted[0].params : null,
    return_type: null,
    value_type: null,
    readonly: false,
    optional: false,
  };
}

function extractContainerMembers(ts, checker, resolved, containerName, relFile) {
  const records = [];
  const instanceNames = new Set(
    resolved.members ? [...resolved.members.values()].map(sym => sym.getName()) : [],
  );
  // `members` holds instance members; `exports` holds the static side.
  const memberTables = [
    [resolved.members, false],
    [resolved.exports, true],
  ];
  for (const [table, isStatic] of memberTables) {
    if (!table) continue;
    for (const memberSym of table.values()) {
      const rawName = memberSym.getName();
      if (
        memberSym.flags & ts.SymbolFlags.Constructor ||
        rawName === '__constructor' ||
        rawName === 'prototype' ||
        rawName.startsWith('ɵ')
      ) {
        continue;
      }
      const decls = memberSym.getDeclarations() || [];
      if (isPrivateMember(ts, memberSym, decls)) continue;
      const displayName = `${containerName}.${rawName}`;
      // A static member may share its name with an instance member, so it gets
      // a distinct record name only in that case.
      const fullName =
        isStatic && instanceNames.has(rawName) ? `${containerName}.static ${rawName}` : displayName;
      const staticLead = isStatic ? 'static ' : '';
      const decl = decls[0];
      const hasGet = Boolean(memberSym.flags & ts.SymbolFlags.GetAccessor);
      const hasSet = Boolean(memberSym.flags & ts.SymbolFlags.SetAccessor);
      const optional = Boolean(memberSym.flags & ts.SymbolFlags.Optional);

      if (hasGet || hasSet) {
        const getterDecl = decls.find(d => ts.isGetAccessorDeclaration(d));
        const setterDecl = decls.find(d => ts.isSetAccessorDeclaration(d));
        const valType = getterDecl
          ? getTypeText(
              ts,
              getterDecl.type,
              checker.getTypeOfSymbolAtLocation(memberSym, getterDecl),
              checker,
              getterDecl,
            )
          : getTypeText(
              ts,
              setterDecl?.parameters?.[0]?.type,
              checker.getTypeOfSymbolAtLocation(memberSym, setterDecl || decl),
              checker,
              setterDecl || decl,
            );
        const readonly = hasGet && !hasSet;
        const prefix = readonly ? 'readonly ' : '';
        const optStr = optional ? '?' : '';
        records.push({
          name: fullName,
          kind: 'property',
          signature: `${staticLead}${prefix}${displayName}${optStr}: ${valType}`,
          file: relFile,
          params: null,
          return_type: null,
          value_type: valType,
          readonly,
          optional,
        });
        continue;
      }

      if (memberSym.flags & ts.SymbolFlags.Method) {
        const type = checker.getTypeOfSymbolAtLocation(memberSym, decl);
        const rec = extractCallableRecord(ts, checker, fullName, 'method', relFile, type, decls, {
          optional,
          lead: isStatic ? 'static' : '',
          displayName,
        });
        if (rec) records.push(rec);
        continue;
      }

      if (memberSym.flags & ts.SymbolFlags.Property) {
        const readonly = decls.some(d =>
          Boolean(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly),
        );
        const valType = getTypeText(
          ts,
          decl?.type,
          checker.getTypeOfSymbolAtLocation(memberSym, decl),
          checker,
          decl,
        );
        const prefix = readonly ? 'readonly ' : '';
        const optStr = optional ? '?' : '';
        records.push({
          name: fullName,
          kind: 'property',
          signature: `${staticLead}${prefix}${displayName}${optStr}: ${valType}`,
          file: relFile,
          params: null,
          return_type: null,
          value_type: valType,
          readonly,
          optional,
        });
      }
    }
  }
  return records;
}

function buildContainerHeader(decl, kind, name) {
  const sf = decl?.getSourceFile();
  const generics = formatTypeParams(decl);
  const clauses = decl?.heritageClauses
    ? ` ${decl.heritageClauses.map(h => normalizeWs(h.getText(sf))).join(' ')}`
    : '';
  return `${kind} ${name}${generics}${clauses}`.trim();
}

function extractEnumRecords(ts, checker, resolved, enumName, relFile, decl) {
  const records = [
    {
      name: enumName,
      kind: 'enum',
      signature: buildContainerHeader(decl, 'enum', enumName),
      file: relFile,
      params: null,
      return_type: null,
      value_type: null,
      readonly: false,
      optional: false,
    },
  ];
  if (!resolved.exports) return records;
  for (const memberSym of resolved.exports.values()) {
    if (!(memberSym.flags & ts.SymbolFlags.EnumMember)) continue;
    const mDecl = memberSym.valueDeclaration || memberSym.getDeclarations()?.[0];
    const memberName = memberSym.getName();
    const constVal = mDecl ? checker.getConstantValue(mDecl) : undefined;
    let valStr = '';
    if (typeof constVal === 'string') {
      valStr = JSON.stringify(constVal);
    } else if (typeof constVal === 'number') {
      valStr = String(constVal);
    } else if (mDecl?.initializer) {
      valStr = normalizeWs(mDecl.initializer.getText(mDecl.getSourceFile()));
    }
    const sig = valStr ? `${enumName}.${memberName} = ${valStr}` : `${enumName}.${memberName}`;
    records.push({
      name: `${enumName}.${memberName}`,
      kind: 'enum_member',
      signature: sig,
      file: relFile,
      params: null,
      return_type: null,
      value_type: null,
      readonly: false,
      optional: false,
    });
  }
  return records;
}

function isInsideRoot(fileName, rootDir) {
  const rel = path.relative(rootDir, fileName).replace(/\\/g, '/');
  return !rel.startsWith('..') && !path.isAbsolute(rel) && !/(^|\/)node_modules\//.test(rel);
}

/**
 * Extracts the records of one exported symbol under `qualifiedName`.
 *
 * `activeNamespaces` holds the namespace symbols currently being expanded, so
 * a namespace that re-exports one of its ancestors is not expanded again.
 */
function extractExportedSymbol(
  ts,
  checker,
  expSym,
  qualifiedName,
  sourceSf,
  rootDir,
  activeNamespaces = new Set(),
) {
  const resolved = expSym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(expSym) : expSym;
  const decls = resolved.getDeclarations() || [];
  const decl = decls[0] || expSym.getDeclarations()?.[0];
  if (!decl) return [];

  const declFile = decl.getSourceFile().fileName || sourceSf.fileName;
  const relFile = path.relative(rootDir, declFile).replace(/\\/g, '/');

  if (resolved.flags & ts.SymbolFlags.Class) {
    const clsDecl = decls.find(d => ts.isClassDeclaration(d)) || decl;
    const ctor = extractConstructorRecord(ts, checker, resolved, clsDecl, qualifiedName, relFile);
    return [
      {
        name: qualifiedName,
        kind: 'class',
        signature: buildContainerHeader(clsDecl, 'class', qualifiedName),
        file: relFile,
        params: null,
        return_type: null,
        value_type: null,
        readonly: false,
        optional: false,
      },
      ...(ctor ? [ctor] : []),
      ...extractContainerMembers(ts, checker, resolved, qualifiedName, relFile),
    ];
  }

  if (resolved.flags & ts.SymbolFlags.Interface) {
    const ifaceDecl = decls.find(d => ts.isInterfaceDeclaration(d)) || decl;
    return [
      {
        name: qualifiedName,
        kind: 'interface',
        signature: buildContainerHeader(ifaceDecl, 'interface', qualifiedName),
        file: relFile,
        params: null,
        return_type: null,
        value_type: null,
        readonly: false,
        optional: false,
      },
      ...extractContainerMembers(ts, checker, resolved, qualifiedName, relFile),
    ];
  }

  if (resolved.flags & ts.SymbolFlags.Enum) {
    const enumDecl = decls.find(d => ts.isEnumDeclaration(d)) || decl;
    return extractEnumRecords(ts, checker, resolved, qualifiedName, relFile, enumDecl);
  }

  if (resolved.flags & ts.SymbolFlags.Function) {
    const type = checker.getTypeOfSymbolAtLocation(resolved, decl);
    const rec = extractCallableRecord(ts, checker, qualifiedName, 'function', relFile, type, decls);
    return rec ? [rec] : [];
  }

  if (resolved.flags & ts.SymbolFlags.TypeAlias) {
    const aliasDecl = decls.find(d => ts.isTypeAliasDeclaration(d)) || decl;
    const rhs = getTypeText(
      ts,
      aliasDecl?.type,
      checker.getDeclaredTypeOfSymbol(resolved),
      checker,
      aliasDecl,
    );
    return [
      {
        name: qualifiedName,
        kind: 'type',
        signature: `type ${qualifiedName}${formatTypeParams(aliasDecl)} = ${rhs}`,
        file: relFile,
        params: null,
        return_type: null,
        value_type: rhs,
        readonly: false,
        optional: false,
      },
    ];
  }

  if (resolved.flags & ts.SymbolFlags.Variable) {
    const varDecl = decls.find(d => ts.isVariableDeclaration(d)) || decl;
    const valType = getTypeText(
      ts,
      varDecl?.type,
      checker.getTypeOfSymbolAtLocation(resolved, decl),
      checker,
      decl,
    );
    return [
      {
        name: qualifiedName,
        kind: 'const',
        signature: `const ${qualifiedName}: ${valType}`,
        file: relFile,
        params: null,
        return_type: null,
        value_type: valType,
        readonly: true,
        optional: false,
      },
    ];
  }

  if (resolved.flags & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule)) {
    const namespaceRecord = {
      name: qualifiedName,
      kind: 'namespace',
      signature: `namespace ${qualifiedName}`,
      file: relFile,
      params: null,
      return_type: null,
      value_type: null,
      readonly: false,
      optional: false,
    };
    // Namespaces declared outside the package (for example a re-exported
    // dependency) stay opaque: their members are not this package's API.
    if (activeNamespaces.has(resolved) || !isInsideRoot(declFile, rootDir)) {
      return [namespaceRecord];
    }
    activeNamespaces.add(resolved);
    try {
      const members = checker
        .getExportsOfModule(resolved)
        .flatMap(memberSym =>
          extractExportedSymbol(
            ts,
            checker,
            memberSym,
            `${qualifiedName}.${memberSym.getName()}`,
            sourceSf,
            rootDir,
            activeNamespaces,
          ),
        );
      return [namespaceRecord, ...members];
    } finally {
      activeNamespaces.delete(resolved);
    }
  }

  return [
    {
      name: qualifiedName,
      kind: 'export',
      signature: qualifiedName,
      file: relFile,
      params: null,
      return_type: null,
      value_type: null,
      readonly: false,
      optional: false,
    },
  ];
}

function runExtractionInDir(rootDir, pkgJson, dtsKeys, ts) {
  const entrypoints = resolveEntrypoints(pkgJson, dtsKeys);
  if (entrypoints.length === 0) return [];
  const compilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    allowJs: false,
    skipLibCheck: true,
    strictNullChecks: true,
  };
  const rootFiles = entrypoints.map(ep => path.join(rootDir, ep.file));
  const host = ts.createCompilerHost(compilerOptions);
  const origFileExists = host.fileExists.bind(host);
  host.fileExists = fileName =>
    origFileExists(fileName) ||
    (/\.[cm]?js$/.test(fileName) && origFileExists(fileName.replace(/\.[cm]?js$/, '.d.ts')));
  const program = ts.createProgram(rootFiles, compilerOptions, host);
  const checker = program.getTypeChecker();

  const merged = new Map();
  for (const ep of entrypoints) {
    const absPath = path.join(rootDir, ep.file);
    const sf = program.getSourceFile(absPath);
    if (!sf) continue;
    const modSym = checker.getSymbolAtLocation(sf);
    if (!modSym) continue;
    for (const expSym of checker.getExportsOfModule(modSym)) {
      const exportName = expSym.getName();
      const qualifiedName = ep.prefix ? `${ep.prefix}:${exportName}` : exportName;
      for (const rec of extractExportedSymbol(ts, checker, expSym, qualifiedName, sf, rootDir)) {
        if (!merged.has(rec.name)) {
          merged.set(rec.name, rec);
        }
      }
    }
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Extracts normalized public API symbols from an in-memory `.d.ts` file map.
 *
 * @param {object} options - Extraction inputs.
 * @param {Record<string, string>} options.files - Map of normalized path to content.
 * @param {object | null} [options.packageJson] - Optional parsed `package.json`.
 * @param {object} [options.ts] - Optional loaded `typescript` module.
 * @return {Array<object>} Extracted public API symbol records.
 */
export function extractDtsSurface({files, packageJson = null, ts = loadTypeScript()}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2ui-ts-api-'));
  try {
    const dtsKeys = [];
    let resolvedPkgJson = packageJson;
    for (const [relPath, content] of Object.entries(files)) {
      const cleanRel = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
      if (cleanRel === 'package.json' && resolvedPkgJson == null) {
        try {
          resolvedPkgJson = JSON.parse(content);
        } catch {
          resolvedPkgJson = null;
        }
        continue;
      }
      if (/\.d\.[cm]?ts$/.test(cleanRel)) {
        dtsKeys.push(cleanRel);
      }
      const dest = path.join(tmpDir, cleanRel);
      fs.mkdirSync(path.dirname(dest), {recursive: true});
      fs.writeFileSync(dest, content, 'utf8');
    }
    dtsKeys.sort();
    return runExtractionInDir(tmpDir, resolvedPkgJson, dtsKeys, ts);
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

function collectDiskDtsKeys(rootDir) {
  const keys = [];
  const walk = curDir => {
    for (const entry of fs.readdirSync(curDir, {withFileTypes: true})) {
      const full = path.join(curDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        walk(full);
      } else if (entry.isFile() && /\.d\.[cm]?ts$/.test(entry.name)) {
        keys.push(path.relative(rootDir, full).replace(/\\/g, '/'));
      }
    }
  };
  walk(rootDir);
  return keys.sort();
}

function runCli(argv) {
  let targetDir = '';
  let tsRoot = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir' && argv[i + 1]) {
      targetDir = argv[++i];
    } else if (argv[i] === '--ts-root' && argv[i + 1]) {
      tsRoot = argv[++i];
    }
  }
  if (!targetDir) {
    throw new Error('Usage: api_surface.mjs --dir <dts-dir> [--ts-root <repo>]');
  }
  const absDir = path.resolve(targetDir);
  const pkgPath = path.join(absDir, 'package.json');
  const pkgJson = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : null;
  const dtsKeys = collectDiskDtsKeys(absDir);
  const ts = loadTypeScript(tsRoot ? [tsRoot] : []);
  const symbols = runExtractionInDir(absDir, pkgJson, dtsKeys, ts);
  process.stdout.write(`${JSON.stringify(symbols)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
