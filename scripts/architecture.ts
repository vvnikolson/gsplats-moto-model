import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { parse } from 'vue/compiler-sfc';

/** Source text keyed by absolute path; tests can supply files without writing fixtures. */
export type Sources = ReadonlyMap<string, string>;

const slash = (file: string): string => file.replaceAll('\\', '/');
const absolute = (file: string): string => slash(path.resolve(file));
const publicEntries = new Set(['engine/index.ts', 'workspace/index.ts', 'math/index.ts']);
// Outline has separate configuration and GPU entries; neither is a new domain-level gateway.
const outlineEntries = new Set(['engine/outline/index.ts', 'engine/outline/runtime.ts']);
const annotationEntries = new Set(['engine/annotations/index.ts', 'engine/annotations/runtime.ts']);
const annotationModels = new Set([
  'ui/annotations/AnnotationPresentation.ts',
  'ui/annotations/AnnotationDriver.ts',
  'ui/annotations/AnnotationSettings.ts',
]);
const annotationHosts = new Set([
  'engine/core/SplatViewer.ts',
  'engine/splats/SplatAssembly.ts',
  'engine/splats/CompiledSplatAssembly.ts',
]);
const graphicsHosts = new Set(['workspace/CanvasViewer.ts', 'workspace/BrowserGraphicsRuntime.ts']);
const browserTypes = new Set([
  'window',
  'document',
  'navigator',
  'DOMException',
  'HTMLElement',
  'ResizeObserver',
  'PointerEvent',
  'MouseEvent',
  'WheelEvent',
  'TouchEvent',
  'DOMMatrix',
  'CSSStyleDeclaration',
  'domElement',
  'ownerDocument',
  'getBoundingClientRect',
  'clientWidth',
  'clientHeight',
  'appendChild',
  'requestAnimationFrame',
  'cancelAnimationFrame',
]);

function domain(file: string): string {
  const first = file.split('/')[0]!;
  return ['engine', 'workspace', 'math', 'ui', 'shared', 'assemblies', 'types'].includes(first)
    ? first
    : 'bootstrap';
}

/** Uses the project's resolver, including aliases; Vue files need a source-file fallback. */
function resolver(root: string, sources: Sources) {
  const config = ts.readConfigFile(path.join(root, 'tsconfig.app.json'), (file) =>
    ts.sys.readFile(file),
  );
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
  const exists = (file: string): boolean => sources.has(absolute(file)) || ts.sys.fileExists(file);
  const host = { ...ts.sys, fileExists: exists };
  return (specifier: string, from: string): string | null => {
    const resolved = ts.resolveModuleName(specifier, from, options, host).resolvedModule
      ?.resolvedFileName;
    if (resolved) {
      return absolute(resolved);
    }
    const base = specifier.startsWith('@/')
      ? path.join(root, 'src', specifier.slice(2))
      : path.resolve(path.dirname(from), specifier);
    for (const candidate of [base, base + '.ts', base + '.vue', path.join(base, 'index.ts')]) {
      if (exists(candidate)) {
        return absolute(candidate);
      }
    }
    return null;
  };
}

/** Checks import directions and source access, including type-only imports and Vue scripts. */
export function checkImports(root: string, sources: Sources): string[] {
  const src = absolute(path.join(root, 'src')) + '/';
  const resolve = resolver(root, sources);
  const errors: string[] = [];
  const edges = new Map<string, Set<string>>();
  for (const [file, text] of sources) {
    const relative = absolute(file).slice(src.length);
    const owner = domain(relative);
    let inspectorImports = 0;
    const report = (message: string): void => {
      errors.push(`${relative}: ${message}`);
    };
    if (owner === 'bootstrap' && !['App.vue', 'main.ts'].includes(relative)) {
      report('Source modules must belong to a declared domain.');
    }
    const scripts = file.endsWith('.vue')
      ? (() => {
          const result = parse(text, { filename: file });
          if (result.errors.length) {
            report('Cannot parse Vue SFC.');
          }
          return [result.descriptor.script?.content, result.descriptor.scriptSetup?.content].filter(
            (s): s is string => s !== undefined,
          );
        })()
      : [text];
    for (const code of scripts) {
      if (/@(?:ts-ignore|ts-nocheck|vite-ignore)\b|(?:eslint|oxlint)-disable/.test(code)) {
        report('Boundary checks cannot be disabled inline.');
      }
      const ast = ts.createSourceFile(
        file,
        code,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const dependency = (node: ts.Node | undefined, dynamic = false): void => {
        if (!node || !ts.isStringLiteralLike(node)) {
          report('Module specifiers must be static string literals.');
          return;
        }
        const name = node.text;
        if (name === 'tweakpane') {
          if (!relative.startsWith('ui/workspace/settingsInspector/')) {
            report('Tweakpane is private to the settings inspector.');
          }
          return;
        }
        if (name.startsWith('three')) {
          const allowed =
            (owner === 'engine' &&
              /^three\/(webgpu|tsl|addons\/(objects|loaders|utils)\/[^]+)$/.test(name)) ||
            (relative === 'workspace/BrowserGraphicsRuntime.ts' &&
              ['three/webgpu', 'three/addons/inspector/Inspector.js'].includes(name)) ||
            (relative === 'types/three-gaussian-splat.d.ts' &&
              ['three/webgpu', 'three/addons/objects/GaussianSplat.js'].includes(name));
          if (!allowed) {
            report(`Graphics import is private: ${name}`);
          }
          return;
        }
        if (name === 'vue') {
          if (annotationModels.has(relative)) {
            report('Annotation models cannot depend on Vue.');
          }
          if (owner !== 'ui' && !['App.vue', 'main.ts'].includes(relative)) {
            report('Vue is allowed only in UI/bootstrap.');
          }
          return;
        }
        if (name.startsWith('/models/') && owner === 'assemblies' && name.endsWith('.spz?url')) {
          return;
        }
        if (relative === 'main.ts' && name === './style.css') {
          return;
        }
        if (!name.startsWith('.') && !name.startsWith('@/')) {
          report(`External dependency is not allowed: ${name}`);
          return;
        }
        const target = resolve(name, file);
        if (!target || !target.startsWith(src)) {
          report(`Unresolved or outside src: ${name}`);
          return;
        }
        const destination = target.slice(src.length);
        if (
          annotationModels.has(relative) &&
          destination.startsWith('ui/') &&
          !annotationModels.has(destination)
        ) {
          report('Annotation models cannot depend on UI adapters.');
        }
        if (
          destination.startsWith('ui/workspace/settingsInspector/') &&
          !relative.startsWith('ui/workspace/settingsInspector/')
        ) {
          if (
            dynamic &&
            relative === 'ui/workspace/settingsInspectorActivation.ts' &&
            destination === 'ui/workspace/settingsInspector/index.ts'
          ) {
            inspectorImports++;
          } else {
            report('The settings inspector is available only through its dynamic activation.');
          }
        }
        const next = domain(destination);
        const insideAnnotations = relative.startsWith('engine/annotations/');
        if (destination.startsWith('engine/annotations/')) {
          if (!insideAnnotations && !annotationEntries.has(destination)) {
            report(`Annotations implementation is private: ${destination}`);
          }
          if (insideAnnotations && annotationEntries.has(destination)) {
            report('Annotations implementations must not import their own facade.');
          }
          if (destination === 'engine/annotations/runtime.ts' && !annotationHosts.has(relative)) {
            report('Annotations runtime is reserved for assembly composition and the viewer.');
          }
        }
        if (insideAnnotations && /^engine\/(splats|core)\//.test(destination)) {
          report('Annotations cannot depend on splats or viewer implementations.');
        }
        if (
          relative.startsWith('engine/geometry/') &&
          !destination.startsWith('engine/geometry/') &&
          !['math', 'shared'].includes(next)
        ) {
          report('Geometry cannot depend on feature implementations.');
        }
        const insideOutline = relative.startsWith('engine/outline/');
        if (destination.startsWith('engine/outline/')) {
          if (!insideOutline && !outlineEntries.has(destination)) {
            report(`Outline implementation is private: ${destination}`);
          }
          if (insideOutline && outlineEntries.has(destination)) {
            report('Outline implementations must not import their own facade.');
          }
        }
        if (owner !== next) {
          const allowed =
            (owner === 'engine' && ['math', 'shared'].includes(next)) ||
            (owner === 'workspace' && next === 'engine') ||
            (owner === 'ui' && ['engine', 'workspace', 'math', 'shared'].includes(next)) ||
            (owner === 'assemblies' && next === 'engine') ||
            (owner === 'bootstrap' &&
              ['bootstrap', 'assemblies', 'ui', 'workspace', 'engine'].includes(next));
          if (!allowed) {
            report(`Forbidden direction: ${owner} -> ${next}`);
          }
          const gateway =
            publicEntries.has(destination) ||
            destination === 'shared/changeSignal.ts' ||
            (destination === 'engine/runtime.ts' && graphicsHosts.has(relative)) ||
            (owner === 'bootstrap' && next === 'ui' && destination === 'ui/workspace/index.ts') ||
            (owner === 'bootstrap' &&
              next === 'assemblies' &&
              destination === 'assemblies/moto.ts');
          if (!gateway) {
            report(`Deep import is private: ${destination}`);
          }
          if (!edges.has(owner)) {
            edges.set(owner, new Set());
          }
          edges.get(owner)!.add(next);
        } else if (owner === 'ui') {
          const ownSlice = relative.split('/')[1],
            otherSlice = destination.split('/')[1];
          if (
            ownSlice !== otherSlice &&
            !(ownSlice === 'workspace' && destination === `ui/${otherSlice}/index.ts`)
          ) {
            report(`UI slice is private: ${destination}`);
          }
        }
        const ownSliceEntry =
          owner === 'ui' && destination === `ui/${relative.split('/')[1]}/index.ts`;
        if (
          owner === next &&
          (publicEntries.has(destination) || destination === 'engine/runtime.ts' || ownSliceEntry)
        ) {
          report('Implementations must not import their own public barrel.');
        }
      };
      const visit = (node: ts.Node): void => {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier
        ) {
          dependency(node.moduleSpecifier);
        }
        if (
          ts.isExportDeclaration(node) &&
          !node.exportClause &&
          (publicEntries.has(relative) ||
            relative === 'engine/runtime.ts' ||
            relative === 'ui/annotations/index.ts' ||
            outlineEntries.has(relative) ||
            annotationEntries.has(relative))
        ) {
          report('Public exports must be explicit.');
        }
        if (ts.isImportTypeNode(node)) {
          dependency(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument);
        }
        if (ts.isCallExpression(node)) {
          if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            dependency(node.arguments[0], true);
          }
          if (
            ts.isIdentifier(node.expression) &&
            ['require', 'eval', 'Function'].includes(node.expression.text)
          ) {
            report('Runtime module-loading bypass is forbidden.');
          }
        }
        if (
          ts.isNewExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'Function'
        ) {
          report('Runtime module-loading bypass is forbidden.');
        }
        if (
          ts.isIdentifier(node) &&
          (['math', 'engine'].includes(owner) || annotationModels.has(relative)) &&
          (browserTypes.has(node.text) || /^HTML\w*Element$/.test(node.text))
        ) {
          report(`Browser API is outside this domain: ${node.text}`);
        }
        if (
          ts.isIdentifier(node) &&
          (owner === 'math' || annotationModels.has(relative)) &&
          ['fetch', 'performance', 'crypto', 'Date', 'setTimeout', 'setInterval'].includes(
            node.text,
          )
        ) {
          report(`Pure models cannot access platform state: ${node.text}`);
        }
        if (
          ts.isElementAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'globalThis'
        ) {
          report('Computed access to platform globals is forbidden.');
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }
    if (relative === 'ui/workspace/settingsInspectorActivation.ts' && inspectorImports !== 1) {
      report('The settings inspector requires exactly one dynamic import.');
    }
  }
  const visitDomain = (current: string, trail: readonly string[]): void => {
    if (trail.includes(current)) {
      errors.push(`Domain cycle: ${[...trail, current].join(' -> ')}`);
      return;
    }
    for (const next of edges.get(current) ?? []) {
      visitDomain(next, [...trail, current]);
    }
  };
  for (const owner of edges.keys()) {
    visitDomain(owner, []);
  }
  return [...new Set(errors)];
}

/** Checks public signatures and actual values passed into numerical kernels. */
export function checkTypes(root: string, overrides: Sources = new Map()): string[] {
  const entries = ['src/engine/index.ts', 'src/workspace/index.ts'].map((file) =>
    path.resolve(root, file),
  );
  const config = ts.readConfigFile(path.join(root, 'tsconfig.app.json'), (file) =>
    ts.sys.readFile(file),
  );
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host),
    exists = host.fileExists.bind(host);
  host.readFile = (file) => overrides.get(absolute(file)) ?? read(file);
  host.fileExists = (file) => overrides.has(absolute(file)) || exists(file);
  const program = ts.createProgram(entries, options, host);
  const checker = program.getTypeChecker();
  const errors = new Set<string>();
  const numericFiles = absolute(path.join(root, 'src/math')) + '/';
  const sourceFiles = absolute(path.join(root, 'src')) + '/';
  const graphicsValue = (type: ts.Type, seen = new Set<ts.Type>()): boolean => {
    if (seen.has(type)) {
      return false;
    }
    seen.add(type);
    const declarations = type.getSymbol()?.declarations ?? [];
    if (
      declarations.some((node) =>
        /[/\\](?:@types[/\\]three|three[/\\]src)[/\\]/.test(node.getSourceFile().fileName),
      )
    ) {
      return true;
    }
    if (
      type.flags & ts.TypeFlags.UnionOrIntersection &&
      (type as ts.UnionOrIntersectionType).types.some((part) => graphicsValue(part, seen))
    ) {
      return true;
    }
    if ((type.aliasTypeArguments ?? []).some((argument) => graphicsValue(argument, seen))) {
      return true;
    }
    if (
      type.flags & ts.TypeFlags.Object &&
      (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
      checker
        .getTypeArguments(type as ts.TypeReference)
        .some((argument) => graphicsValue(argument, seen))
    ) {
      return true;
    }
    if (declarations.some((node) => program.isSourceFileDefaultLibrary(node.getSourceFile()))) {
      return false;
    }
    return checker.getPropertiesOfType(type).some((property) => {
      const at = property.valueDeclaration ?? property.declarations?.[0];
      return (
        at !== undefined && graphicsValue(checker.getTypeOfSymbolAtLocation(property, at), seen)
      );
    });
  };
  for (const source of program.getSourceFiles()) {
    const file = absolute(source.fileName);
    if (!file.startsWith(sourceFiles) || file.startsWith(numericFiles)) {
      continue;
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const declaration = checker.getResolvedSignature(node)?.declaration;
        if (
          declaration &&
          absolute(declaration.getSourceFile().fileName).startsWith(numericFiles)
        ) {
          for (const argument of node.arguments ?? []) {
            let value = argument;
            while (
              ts.isAsExpression(value) ||
              ts.isTypeAssertionExpression(value) ||
              ts.isParenthesizedExpression(value) ||
              ts.isNonNullExpression(value) ||
              ts.isSatisfiesExpression(value)
            ) {
              value = value.expression;
            }
            if (graphicsValue(checker.getTypeAtLocation(value))) {
              const { line, character } = source.getLineAndCharacterOfPosition(
                node.getStart(source),
              );
              errors.add(
                `${slash(path.relative(root, source.fileName))}:${line + 1}:${character + 1}: Three.js instances cannot be passed into numerical kernels.`,
              );
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const visited = new Set<ts.Type>();
  const capabilities = new Set([
    'ViewerPort',
    'OutlineControl',
    'OutlineControls',
    'OutlineAppearance',
    'UnsubscribeFn',
    'CanvasViewerFactory',
    'CanvasViewerPort',
    'CanvasViewerOptions',
    'createCanvasViewer',
    'resolveViewerDiagnostics',
  ]);
  const dtoVisited = new Set<ts.Type>();
  const inspectDTO = (type: ts.Type, trail: string): void => {
    if (dtoVisited.has(type)) {
      return;
    }
    dtoVisited.add(type);
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const constraint = (type as ts.TypeParameter).getConstraint();
      if (constraint) {
        inspectDTO(constraint, trail);
      }
      return;
    }
    if (type.flags & ts.TypeFlags.UnionOrIntersection) {
      for (const part of (type as ts.UnionOrIntersectionType).types) {
        inspectDTO(part, trail);
      }
      return;
    }
    if (!(type.flags & ts.TypeFlags.Object)) {
      return;
    }
    if (
      checker.getSignaturesOfType(type, ts.SignatureKind.Call).length ||
      checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length
    ) {
      errors.add(`${trail}: DTOs cannot contain functions or constructors.`);
      return;
    }
    const symbol = type.getSymbol();
    const declarations = symbol?.declarations ?? [];
    if (checker.isArrayType(type) || checker.isTupleType(type)) {
      const target = (type as ts.TypeReference).target;
      const immutable = checker.isTupleType(type)
        ? (target as ts.TupleType).readonly
        : symbol?.name === 'ReadonlyArray';
      if (!immutable) {
        errors.add(`${trail}: DTO arrays must be readonly.`);
      }
      for (const argument of checker.getTypeArguments(type as ts.TypeReference)) {
        inspectDTO(argument, trail);
      }
      return;
    }
    if (
      symbol &&
      (symbol.flags & ts.SymbolFlags.Class ||
        declarations.some((node) => program.isSourceFileDefaultLibrary(node.getSourceFile())))
    ) {
      errors.add(`${trail}: DTOs must contain plain data, not ${symbol.name}.`);
      return;
    }
    for (const property of checker.getPropertiesOfType(type)) {
      const at = property.valueDeclaration ?? property.declarations?.[0];
      if (at) {
        if (
          !ts.canHaveModifiers(at) ||
          !ts.getModifiers(at)?.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword)
        ) {
          errors.add(`${trail}.${property.name}: DTO fields must be readonly.`);
        }
        inspectDTO(checker.getTypeOfSymbolAtLocation(property, at), `${trail}.${property.name}`);
      }
    }
  };
  const allowedOrigins = [
    'src/engine/index.ts',
    'src/engine/contracts.ts',
    'src/engine/ports.ts',
    'src/engine/outline/public.ts',
    'src/engine/annotations/public.ts',
    'src/workspace/index.ts',
    'src/workspace/contracts.ts',
    'src/workspace/threeInspector.ts',
  ];
  const inspect = (type: ts.Type, trail: string, mountElement = false): void => {
    if (type.flags & ts.TypeFlags.Any) {
      errors.add(`${trail}: any is forbidden in public contracts.`);
      return;
    }
    if (type.flags & ts.TypeFlags.Unknown) {
      if (!trail.endsWith('.onError.error')) {
        errors.add(`${trail}: unknown is only allowed at the error sink.`);
      }
      return;
    }
    const symbol = type.getSymbol();
    const declarations = symbol?.getDeclarations() ?? [];
    if (
      declarations.some((node) =>
        /[/\\]lib\.dom(?:\.iterable)?\.d\.ts$/.test(node.getSourceFile().fileName),
      )
    ) {
      if (!mountElement) {
        errors.add(`${trail}: browser types cannot cross this boundary.`);
      }
      return;
    }
    if (visited.has(type)) {
      return;
    }
    visited.add(type);
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const parameter = type as ts.TypeParameter;
      const constraint = parameter.getConstraint();
      const fallback = parameter.getDefault();
      if (constraint) {
        inspect(constraint, trail);
      }
      if (fallback) {
        inspect(fallback, trail);
      }
    }
    for (const parameter of (type as ts.InterfaceType).typeParameters ?? []) {
      inspect(parameter, trail);
    }
    for (const argument of type.aliasTypeArguments ?? []) {
      inspect(argument, trail);
    }
    if (type.flags & ts.TypeFlags.UnionOrIntersection) {
      for (const part of (type as ts.UnionOrIntersectionType).types) {
        inspect(part, trail);
      }
    }
    if (
      type.flags & ts.TypeFlags.Object &&
      (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference
    ) {
      for (const argument of checker.getTypeArguments(type as ts.TypeReference)) {
        inspect(argument, trail);
      }
    }
    for (const declaration of declarations) {
      const file = slash(path.relative(root, declaration.getSourceFile().fileName));
      if (
        file.includes('node_modules/') &&
        !/[/]typescript[/]lib[/]lib\.[^/]+\.d\.ts$/.test(file)
      ) {
        errors.add(`${trail}: external type ${symbol?.name} leaks into the public API.`);
        return;
      }
      if (
        file.startsWith('src/') &&
        !file.startsWith('src/math/') &&
        !allowedOrigins.includes(file)
      ) {
        errors.add(`${trail}: private type from ${file}.`);
        return;
      }
    }
    if (declarations.some((node) => program.isSourceFileDefaultLibrary(node.getSourceFile()))) {
      return;
    }
    for (const property of checker.getPropertiesOfType(type)) {
      const at = property.valueDeclaration ?? property.declarations?.[0];
      if (at) {
        const mount =
          property.name === 'container' &&
          ts.isInterfaceDeclaration(at.parent) &&
          at.parent.name.text === 'CanvasViewerOptions' &&
          slash(path.relative(root, at.getSourceFile().fileName)) === 'src/workspace/contracts.ts';
        inspect(
          checker.getTypeOfSymbolAtLocation(property, at),
          `${trail}.${property.name}`,
          mount,
        );
      }
    }
    for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct]) {
      for (const signature of checker.getSignaturesOfType(type, kind)) {
        for (const parameter of signature.typeParameters ?? []) {
          inspect(parameter, trail);
        }
        for (const parameter of signature.parameters) {
          const at = parameter.valueDeclaration ?? parameter.declarations?.[0];
          if (at) {
            inspect(checker.getTypeOfSymbolAtLocation(parameter, at), `${trail}.${parameter.name}`);
          }
        }
        inspect(checker.getReturnTypeOfSignature(signature), `${trail}.return`);
      }
    }
  };
  for (const entry of entries) {
    const source = program.getSourceFile(entry);
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) {
      errors.add(`Public entry is missing: ${entry}`);
      continue;
    }
    for (let symbol of checker.getExportsOfModule(module)) {
      if (symbol.flags & ts.SymbolFlags.Alias) {
        symbol = checker.getAliasedSymbol(symbol);
      }
      const at = symbol.valueDeclaration ?? symbol.declarations?.[0];
      if (!at) {
        continue;
      }
      const type =
        symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)
          ? checker.getDeclaredTypeOfSymbol(symbol)
          : checker.getTypeOfSymbolAtLocation(symbol, at);
      visited.clear();
      dtoVisited.clear();
      inspect(type, symbol.name);
      if (!capabilities.has(symbol.name)) {
        inspectDTO(type, symbol.name);
      }
    }
  }
  return [...errors];
}

/** Runs the same policy from tests, lint and the production build. */
export function checkArchitecture(root = process.cwd()): string[] {
  const directory = path.join(root, 'src');
  const sources = new Map<string, string>();
  for (const name of fs.readdirSync(directory, { recursive: true })) {
    if (typeof name !== 'string' || !/\.(ts|tsx|vue)$/.test(name)) {
      continue;
    }
    const file = absolute(path.join(directory, name));
    sources.set(file, fs.readFileSync(file, 'utf8'));
  }
  return [...checkImports(root, sources), ...checkTypes(root)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const errors = checkArchitecture();
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Architecture boundaries passed.');
  }
}
