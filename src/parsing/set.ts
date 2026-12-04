import { SyntaxNode } from 'web-tree-sitter';
import { isOption, isCommandWithName, isTopLevelDefinition, findParentCommand, isConditionalCommand, hasParentFunction, findParentScope, findParentWithFallback, isFunctionDefinition } from '../utils/node-types';
import { Option, findOptions, findOptionsSet, isMatchingOption } from './options';
import { LspDocument } from '../document';
import { FishSymbol, ModifierScopeTag, SetModifierToScopeTag } from './symbol';
import { DefinitionScope, ScopeTag } from '../utils/definition-scope';
import { CommandWordReferenceRules } from './word-references';

export const SetOptions = [
  Option.create('-U', '--universal'),
  Option.create('-g', '--global'),
  Option.create('-f', '--function'),
  Option.create('-l', '--local'),
  Option.create('-x', '--export'),
  Option.create('-u', '--unexport'),
  Option.long('--path'),
  Option.long('--unpath'),
  Option.create('-a', '--append'),
  Option.create('-p', '--prepend'),
  Option.create('-e', '--erase'),
  Option.create('-q', '--query'),
  Option.create('-n', '--names'),
  Option.create('-S', '--show'),
  Option.long('--no-event'),
  Option.create('-L', '--long'),
  Option.create('-h', '--help'),
];

/** `set -q/-e/-S NAME …`: every name is a variable reference. */
export const SetWordReferences: CommandWordReferenceRules = {
  options: SetOptions,
  rules: [
    { positional: 'all', kind: 'variable', when: SetOptions.filter(o => o.equalsRawOption('-q', '--query', '-e', '--erase', '-S', '--show')) },
  ],
};

// const setModifiers = SetOptions.filter(option => option.equalsRawLongOption('--universal', '--global', '--function', '--local'));
export const SetModifiers = [
  Option.create('-U', '--universal'),
  Option.create('-g', '--global'),
  Option.create('-f', '--function'),
  Option.create('-l', '--local'),
];

const SetQueryOption = Option.create('-q', '--query');
const SetNonDefinitionOptions = [
  SetQueryOption,
  Option.create('-n', '--names'),
  Option.create('-S', '--show'),
  Option.create('-e', '--erase'),
];

export function isSetDefinition(node: SyntaxNode) {
  return isCommandWithName(node, 'set') && !node.children.some(child => isMatchingOption(child, ...SetNonDefinitionOptions));
}

export function isSetQueryDefinition(node: SyntaxNode) {
  return isCommandWithName(node, 'set') && node.children.some(child => isMatchingOption(child, SetQueryOption));
}

export function getSetCommandScopeTag(document: LspDocument, node: SyntaxNode): ScopeTag | null {
  if (!isCommandWithName(node, 'set')) return null;

  const searchNodes = findSetChildren(node);
  const modifierOption = findOptionsSet(searchNodes, SetModifiers).pop();
  if (modifierOption) {
    return SetModifierToScopeTag(modifierOption.option) as ScopeTag;
  }

  return getFallbackModifierScope(document, node) as ScopeTag;
}

/**
 * True when a `set` command carries an explicit scope modifier (`-U`/`-g`/`-f`/`-l`).
 * Distinguishes a scope-targeted query like `set -lq VAR` from a bare `set -q VAR`,
 * which queries every scope. Export/unexport (`-x`/`-u`) and query/erase/show flags
 * are not scope modifiers and do not count.
 */
export function setCommandHasExplicitScopeModifier(node: SyntaxNode): boolean {
  if (!isCommandWithName(node, 'set')) return false;
  const searchNodes = findSetChildren(node);
  return findOptionsSet(searchNodes, SetModifiers).length > 0;
}

/**
 * checks if a node is the variable name of a set command
 * set -g -x foo '...'
 *           ^-- cursor is here
 */
export function isSetVariableDefinitionName(node: SyntaxNode, excludeQuery = true): boolean {
  const parent = node.parent;
  if (!parent) return false;
  // The name is the first non-option argument, or the first named child of it when it
  // is a concatenation (`set -e PATH[1]`). Position is checked before the flag scan.
  let setCommandNode: SyntaxNode;
  let argumentNode: SyntaxNode;
  if (isCommandWithName(parent, 'set')) {
    if (isOption(node)) return false;
    setCommandNode = parent;
    argumentNode = node;
  } else if (
    parent.type === 'concatenation'
    && parent.parent
    && isCommandWithName(parent.parent, 'set')
  ) {
    if (!parent.firstNamedChild?.equals(node)) return false;
    setCommandNode = parent.parent;
    argumentNode = parent;
  } else {
    return false;
  }

  const definitionNode = setCommandNode.childrenForFieldName('argument').find(n => !isOption(n));
  if (!definitionNode?.equals(argumentNode)) return false;
  return !excludeQuery || isSetDefinition(setCommandNode);
}

function getFallbackModifierScope(document: LspDocument, node: SyntaxNode) {
  const autoloadType = document.getAutoloadType();
  switch (autoloadType) {
    case 'conf.d':
    case 'config':
    case 'functions':
      return isTopLevelDefinition(node) ? 'global' : hasParentFunction(node) ? 'function' : 'inherit';
    case 'completions':
      return isTopLevelDefinition(node) ? 'local' : hasParentFunction(node) ? 'function' : 'local';
    case '':
      return 'local';
    default:
      return 'inherit';
  }
}

export function findSetChildren(node: SyntaxNode) {
  const children = node.childrenForFieldName('argument');
  const firstNonOption = children.findIndex(child => !isOption(child));
  return children.slice(0, firstNonOption + 1);
}

export function setModifierDetailDescriptor(node: SyntaxNode) {
  let children = node.childrenForFieldName('argument');
  if (isSetDefinition(node)) children = findSetChildren(node);

  const options = findOptions(children, SetModifiers);
  const exportedOption = options.found.find(o => o.option.equalsRawOption('-x', '--export') || o.option.equalsRawOption('-u', '--unexport'));
  const exportedStr = exportedOption ? exportedOption.option.isOption('-x', '--export') ? 'exported' : 'unexported' : '';
  const modifier = options.found.find(o => o.option.equalsRawOption('-U', '-g', '-f', '-l'));
  if (modifier) {
    switch (true) {
      case modifier.option.isOption('-U', '--universal'):
        return ['universally scoped', exportedStr].filter(Boolean).join('; ');
      case modifier.option.isOption('-g', '--global'):
        return ['globally scoped', exportedStr].filter(Boolean).join('; ');
      case modifier.option.isOption('-f', '--function'):
        return ['function scoped', exportedStr].filter(Boolean).join('; ');
      case modifier.option.isOption('-l', '--local'):
        return ['locally scoped', exportedStr].filter(Boolean).join('; ');
      default:
        return ['', exportedStr].filter(Boolean).join('; ');
    }
  }
  return ['', exportedStr].filter(Boolean).join('; ');
}

function findParentScopeNode(commandNode: SyntaxNode, modifier: ModifierScopeTag): SyntaxNode {
  switch (modifier) {
    case 'universal':
    case 'global':
    case 'function':
      return findParentWithFallback(commandNode, (n) => isFunctionDefinition(n));
    case 'inherit':
    case 'local':
    default:
      return findParentScope(commandNode);
  }
}

export function processSetCommand(document: LspDocument, node: SyntaxNode, children: FishSymbol[] = []) {
  /** skip `set -q/--query` && `set -e/--erase` */
  if (!isSetDefinition(node)) return [];
  // create the searchNodes, which are the nodes after the command name, but before the variable name
  const searchNodes = findSetChildren(node);
  // find the definition node, which should be the last node of the searchNodes
  const definitionNode = searchNodes.find(n => !isOption(n));

  const skipText: string[] = ['-', '$', '('];
  if (
    !definitionNode
    || definitionNode.type === 'concatenation' // skip `set -e FOO[1]`
    || skipText.some(t => definitionNode.text.startsWith(t)) // skip `set $FOO`, `set (FOO)`, `set -`
  ) return [];

  const modifierOption = findOptionsSet(searchNodes, SetModifiers).pop();
  let modifier = 'local' as ScopeTag;
  if (modifierOption) {
    modifier = SetModifierToScopeTag(modifierOption.option) as ScopeTag;
  } else {
    modifier = getFallbackModifierScope(document, node) as ScopeTag;
  }

  const options = findOptionsSet(searchNodes, SetOptions).map(o => o.option);

  const scopeNode = findParentScopeNode(node, modifier);

  // fix conditional_command scoping to use the parent command
  // of the conditional_execution statement, so that
  // we can reference the variable in the parent scope
  let parentNode = findParentCommand(node.parent || node) || node.parent || node;
  if (parentNode && isConditionalCommand(parentNode)) {
    while (parentNode && isConditionalCommand(parentNode)) {
      if (parentNode.type === 'function_definition') break;
      if (!parentNode.parent) break;
      parentNode = parentNode.parent;
    }
  }

  return [
    FishSymbol.create(
      definitionNode.text.toString(),
      node,
      definitionNode,
      'SET',
      document,
      document.uri,
      node.text.toString(),
      DefinitionScope.create(scopeNode, modifier),
      options,
      children,
    ),
  ];
}
