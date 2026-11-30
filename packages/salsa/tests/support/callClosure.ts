/**
 * @file The listings a function's call closure reaches, resolved by the TypeScript type checker.
 *
 * From each root (a function, or a method of a class), every call in its
 * body is resolved to what it calls through the type checker: an imported
 * name through its alias to its declaration, a re-export likewise, a name
 * destructured from a dynamic `import()` through its type, and a method
 * through the type it is called on, so a method named like another on
 * another type is not followed. A function passed as an argument counts as
 * called. Declarations in the package's own source are followed; a
 * forbidden listing reached anywhere is a breach, named with the chain of
 * calls that reached it, and an allowed listing ends the walk below it.
 *
 * Key components:
 * - ClosureRoot: one root, by file and name (and class, for a method).
 * - ClosureRules: which files are followed, and which listings are forbidden or allowed.
 * - Breach: a forbidden listing reached, and the chain of calls to it.
 * - closureBreaches_find: every breach from every root.
 *
 * @module
 */

import * as ts from 'typescript';

/** One root: a function declared in a file, or a method of a class there. */
export interface ClosureRoot {
  /** The file it is declared in (absolute). */
  readonly file: string;
  /** Its name. */
  readonly name: string;
  /** The class it is a method of, for a method. */
  readonly className?: string;
}

/** What a closure may reach. */
export interface ClosureRules {
  /** Whether a file's declarations are followed: the package's own source. */
  readonly owns: (fileName: string) => boolean;
  /** Listings no closure may reach, by name. */
  readonly forbidden: ReadonlySet<string>;
  /** Listings a closure may reach; nothing below them is followed. */
  readonly allowed: ReadonlySet<string>;
}

/** A forbidden listing reached from a root. */
export interface Breach {
  /** The root, as `Class.method` or `function`. */
  readonly root: string;
  /** The calls from the root to the listing, the listing last. */
  readonly chain: readonly string[];
}

/** A function-like declaration with a body to walk. */
type Walked = ts.FunctionLikeDeclaration & { body: ts.Node };

/** Whether a node is a function-like declaration with a body. */
function walked_is(node: ts.Node): node is Walked {
  return ts.isFunctionLike(node) && 'body' in node && node.body !== undefined;
}

/** The function a declaration is, or holds: itself, or a variable's or property's function initializer. */
function declaredFunction_get(decl: ts.Declaration): Walked | null {
  if (walked_is(decl)) return decl;
  if ((ts.isVariableDeclaration(decl) || ts.isPropertyDeclaration(decl) || ts.isPropertyAssignment(decl)) && decl.initializer !== undefined && walked_is(decl.initializer)) return decl.initializer;
  return null;
}

/** The node a call's callee names: a property's name, or the identifier itself; null for anything else. */
function calleeName_get(expr: ts.Expression): ts.Node | null {
  if (ts.isPropertyAccessExpression(expr)) return expr.name;
  if (ts.isIdentifier(expr)) return expr;
  return null;
}

/**
 * What a name resolves to: its symbol through any alias, and its declarations; a
 * value that is not a function itself (a destructured binding, a parameter) by its type's symbol.
 */
function name_resolve(checker: ts.TypeChecker, node: ts.Node): { name: string; decls: readonly ts.Declaration[] } | null {
  let symbol: ts.Symbol | undefined = checker.getSymbolAtLocation(node);
  if (symbol === undefined) return null;
  if ((symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol);
  const decls: readonly ts.Declaration[] = symbol.declarations ?? [];
  if (decls.some((decl: ts.Declaration): boolean => ts.isFunctionLike(decl) || declaredFunction_get(decl) !== null)) return { name: symbol.getName(), decls };
  const typed: ts.Symbol | undefined = checker.getTypeAtLocation(node).getSymbol();
  return typed === undefined ? { name: symbol.getName(), decls } : { name: typed.getName() === '__function' ? symbol.getName() : typed.getName(), decls: typed.declarations ?? [] };
}

/** The names a body calls, or passes on as functions: each callee, and each identifier or property given as an argument. */
function calledNames_collect(body: ts.Node): ts.Node[] {
  const names: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee: ts.Node | null = calleeName_get(node.expression);
      if (callee !== null) names.push(callee);
      for (const arg of node.arguments ?? []) {
        const passed: ts.Node | null = calleeName_get(arg);
        if (passed !== null) names.push(passed);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return names;
}

/** The root's declaration: a top-level function, or a method of the named class. */
function root_find(program: ts.Program, root: ClosureRoot): Walked {
  const source: ts.SourceFile | undefined = program.getSourceFile(root.file);
  let found: Walked | null = null;
  const visit = (node: ts.Node): void => {
    if (root.className === undefined && ts.isFunctionDeclaration(node) && node.name?.text === root.name && walked_is(node)) found = node;
    if (root.className !== undefined && ts.isClassDeclaration(node) && node.name?.text === root.className) {
      for (const member of node.members) if (ts.isMethodDeclaration(member) && member.name.getText() === root.name && walked_is(member)) found = member;
    }
  };
  if (source !== undefined) ts.forEachChild(source, visit);
  if (found === null) throw new Error(`no root ${root.className === undefined ? '' : `${root.className}.`}${root.name} in ${root.file}`);
  return found;
}

/** One walk from a root: the checker, the rules, what was walked, and the breaches. */
interface Walk {
  readonly checker: ts.TypeChecker;
  readonly rules: ClosureRules;
  readonly root: string;
  readonly seen: Set<ts.Node>;
  readonly breaches: Breach[];
}

/** Walks one function's body, following what it calls. */
function body_walk(walk: Walk, fn: Walked, chain: readonly string[]): void {
  if (walk.seen.has(fn)) return;
  walk.seen.add(fn);
  for (const node of calledNames_collect(fn.body)) {
    const resolved: { name: string; decls: readonly ts.Declaration[] } | null = name_resolve(walk.checker, node);
    if (resolved === null) continue;
    if (walk.rules.forbidden.has(resolved.name)) {
      walk.breaches.push({ root: walk.root, chain: [...chain, resolved.name] });
      continue;
    }
    if (walk.rules.allowed.has(resolved.name)) continue;
    for (const decl of resolved.decls) {
      const inner: Walked | null = declaredFunction_get(decl);
      if (inner !== null && walk.rules.owns(decl.getSourceFile().fileName)) body_walk(walk, inner, [...chain, resolved.name]);
    }
  }
}

/**
 * Every forbidden listing the roots' call closures reach.
 *
 * @param program - The program the roots are in.
 * @param roots - The roots.
 * @param rules - What is followed, forbidden and allowed.
 * @returns Each breach, with its chain of calls; none when the closures are clean.
 * @throws {Error} When a root is not declared where it is named.
 */
export function closureBreaches_find(program: ts.Program, roots: readonly ClosureRoot[], rules: ClosureRules): Breach[] {
  const checker: ts.TypeChecker = program.getTypeChecker();
  const breaches: Breach[] = [];
  for (const root of roots) {
    const named: string = root.className === undefined ? root.name : `${root.className}.${root.name}`;
    body_walk({ checker, rules, root: named, seen: new Set(), breaches }, root_find(program, root), [named]);
  }
  return breaches;
}
