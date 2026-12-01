import { SyntaxNode } from 'web-tree-sitter';
import { getLeafNodes } from './tree-sitter';
import { isDefinitionName, isEmittedEventDefinitionName, VariableDefinitionKeywords } from '../parsing/barrel';
import { Option, isMatchingOption, isMatchingOptionOrOptionValue, isMatchingOptionValue } from '../parsing/options';
import { isVariableDefinitionName, isFunctionDefinitionName, isAliasDefinitionName, isExportVariableDefinitionName, isArgparseVariableDefinitionName } from '../parsing/barrel';
import { isBuiltin as checkBuiltinName, BuiltInList } from './builtins';
import { findPrebuiltDoc } from './snippets';
import { FishString } from '../parsing/string';

// use the `../parsing/barrel` barrel file's imports for finding the definition names
export {
  isVariableDefinitionName,
  isFunctionDefinitionName,
  isAliasDefinitionName,
  isExportVariableDefinitionName,
  isArgparseVariableDefinitionName,
  isEmittedEventDefinitionName,
  isDefinitionName,
};

/**
 * checks if a node is a variable definition. Current syntax tree from tree-sitter-fish will
 * only tokenize variable names if they are defined in a for loop. Otherwise, they are tokenized
 * with the node type of 'name'.
 *
 * @param {SyntaxNode} node - the node to check if it is a variable definition
 * @returns {boolean} true if the node is a variable definition, false otherwise
 */
export function isVariableDefinition(node: SyntaxNode): boolean {
  return isVariableDefinitionName(node);
}

/**
 * fish shell comment: '# ...'
 */
export function isComment(node: SyntaxNode): boolean {
  return node.type === 'comment' && !isShebang(node);
}

export function isShebang(node: SyntaxNode) {
  const parent = node.parent;
  if (!parent || !isProgram(parent)) {
    return false;
  }
  if (node.startPosition.row !== 0) {
    return false;
  }
  const firstLine = parent.firstChild;
  if (!firstLine) {
    return false;
  }
  if (!node.equals(firstLine)) {
    return false;
  }
  return (
    firstLine.type === 'comment' &&
    firstLine.text.startsWith('#!') &&
    firstLine.text.includes('fish')
  );
}

/**
 * function some_fish_func
 *     ...
 * end
 * @see isFunctionDefinitionName()
 */
export function isFunctionDefinition(node: SyntaxNode): boolean {
  return node.type === 'function_definition';
}

/**
 * checks for all fish types of SyntaxNodes that are commands.
 * This includes: `command`, `test_command`, and `command_substitution`.
 */
export function isCommand(node: SyntaxNode): boolean {
  return [
    'command',
    'test_command',
    'command_substitution',
  ].includes(node.type);
}

export function isFishShippedFunctionName(node: SyntaxNode): boolean {
  return !!findPrebuiltDoc(node.text, 'command');
}

/**
 * Utils for getting before and after '=' sections in a SyntaxNode.text
 *
 * input: `alias cmd=my_cmd && var=value cmd --flag=value`
 *               ^^^ ^^^^^^    ^^^ ^^^^^     ^^^^^^ ^^^^^
 *               ||| ||||||    ||| |||||     |||||| |||||
 *            before |||||| before |||||     before |||||
 *                    after        after            after
 */
export namespace SyntaxNodeText {
  export function beforeEquals(node: SyntaxNode): string {
    return node.text.includes('=')
      ? node.text.slice(0, node.text.indexOf('='))
      : node.text;
  }
  export function afterEquals(node: SyntaxNode): string {
    return node.text.includes('=')
      ? node.text.slice(node.text.indexOf('='), -1)
      : node.text;
  }
}

/**
 * Get the SyntaxNode that holds the command name for a `command` node.
 *
 * Post tree-sitter-fish PR #41, a `command` node may have one or more
 * `override_variable` children (the `VAR=value` prefix syntax) ahead of the
 * actual command name, so the command name is no longer guaranteed to be
 * `firstChild` / `firstNamedChild`. The grammar exposes the command name
 * through the `name` field, which is also available pre-PR, making this the
 * forward-compatible accessor.
 *
 * Returns `null` for non-command node types or when the field is absent.
 */
export function getCommandNameNode(node: SyntaxNode | null | undefined): SyntaxNode | null {
  if (!node) return null;
  if (node.type !== 'command') return null;
  return node.childForFieldName('name');
}

/**
 * Convenience wrapper around `getCommandNameNode` returning the command's
 * textual name, or `undefined` if the node is not a `command` or has no name.
 */
export function getCommandNameText(node: SyntaxNode | null | undefined): string | undefined {
  return getCommandNameNode(node)?.text;
}

/**
 * Checks if a node is a top level function definition. Nodes can be either:
 *   - `node.type === 'function_definition'`
 *   - `node.parent.type === 'function_definition' && node.type === 'word' && node.parent.firstChild.eqauls(node)`
 * This is used to determine if a function is defined inside another function or at the top level of a script.
 * ___
 * ```fish
 * #### T === TRUE && F === FALSE
 * function top_level_function_1; end;
 * # ^-- T      ^-- T
 * if status is-interactive
 *     function top_level_function_2; end;
 *     # ^-- T   ^-- T
 *     function top_level_function_3
 *     # ^-- T  ^-- T
 *          function not_top_level_function; end;
 *          # ^-- F  ^-- F
 *     end
 * end
 * ```
 * ___
 * @param {SyntaxNode} node - the node to check if it is a top level function definition
 * @returns {boolean} true if the node is a top level function definition, false otherwise
 */
export function isTopLevelFunctionDefinition(node: SyntaxNode): boolean {
  if (isFunctionDefinition(node)) {
    return !!(node.parent && isTopLevelDefinition(node.parent));
  }
  if (isFunctionDefinitionName(node)) {
    return !!(node.parent && node.parent.parent && isTopLevelDefinition(node.parent.parent));
  }
  return false;
}

export function isTopLevelDefinition(node: SyntaxNode): boolean {
  let currentNode: SyntaxNode | null = node;
  while (currentNode) {
    if (!currentNode) break;
    if (isProgram(currentNode)) {
      return true;
    }
    if (isFunctionDefinition(currentNode)) {
      return false;
    }
    currentNode = currentNode.parent;
  }
  return true;
}

/**
 * isVariableDefinitionName() || isFunctionDefinitionName()
 */
export function isDefinition(node: SyntaxNode): boolean {
  return isFunctionDefinitionName(node) || isVariableDefinitionName(node);
}

/**
 * Checks whether a node is in a position that can define a symbol name.
 *
 * This is intentionally broader than `isDefinitionName()` and includes:
 * - variable/function/alias definition names
 * - emitted event names (`emit EVENT_NAME`)
 * - completion command targets and option symbols
 *   (`complete -c CMD -s short -l long -o old`)
 */
export function isPossibleDefinitionName(node: SyntaxNode): boolean {
  if (!node || !node.isNamed) return false;

  if (isDefinitionName(node) || isEmittedEventDefinitionName(node)) {
    return true;
  }

  if (isOption(node) || !node.parent || !isCommandWithName(node.parent, 'complete')) {
    return false;
  }

  const previousSibling = node.previousNamedSibling;
  if (!previousSibling) return false;

  return isMatchingOption(
    previousSibling,
    Option.create('-c', '--command').withValue(),
    Option.create('-s', '--short-option').withValue(),
    Option.create('-l', '--long-option').withValue(),
    Option.create('-o', '--old-option').withValue(),
  );
}

/**
 * Checks if a node is the command name of its parent `command` node.
 *
 * Uses the `name` field selector so the check is correct even when the
 * command has `override_variable` prefixes (post tree-sitter-fish PR #41).
 */
export function isCommandName(node: SyntaxNode): boolean {
  const parent = node.parent;
  if (!parent || !isCommand(parent)) return false;
  const cmdName = getCommandNameNode(parent);
  if (!cmdName) return false;
  return node.type === 'word' && node.equals(cmdName);
}

/**
 * the root node of a fish script
 */
export function isProgram(node: SyntaxNode): boolean {
  return node.type === 'program' || node.parent === null;
}

export function isError(node: SyntaxNode | null = null): boolean {
  if (node) {
    return node.type === 'ERROR';
  }
  return false;
}

export function isForLoop(node: SyntaxNode): boolean {
  return node.type === 'for_statement';
}

export function isIfStatement(node: SyntaxNode): boolean {
  return node.type === 'if_statement';
}

export function isElseStatement(node: SyntaxNode): boolean {
  return node.type === 'else_clause';
}

// strict check for if statement or else clauses
export function isConditional(node: SyntaxNode): boolean {
  return ['if_statement', 'else_if_clause', 'else_clause'].includes(node.type);
}

export function isIfOrElseIfConditional(node: SyntaxNode): boolean {
  return ['if_statement', 'else_if_clause'].includes(node.type);
}

export function isPossibleUnreachableStatement(node: SyntaxNode): boolean {
  if (isIfStatement(node)) {
    return node.lastNamedChild?.type === 'else_clause';
  } else if (node.type === 'for_statement') {
    return true;
  } else if (node.type === 'switch_statement') {
    return false;
  }
  return false;
}

export function isClause(node: SyntaxNode): boolean {
  return [
    'case_clause',
    'else_clause',
    'else_if_clause',
  ].includes(node.type);
}

/**
 * statements contain clauses
 */
export function isStatement(node: SyntaxNode): boolean {
  return [
    'for_statement',
    'switch_statement',
    'while_statement',
    'if_statement',
    'begin_statement',
  ].includes(node.type);
}

/**
 * since statement SyntaxNodes contains clauses, treats statements and clauses the same:
 * if ...           - if_statement
 * else if ...      --- else_if_clause
 * else ...         --- else_clause
 * end;
 */
export function isBlock(node: SyntaxNode): boolean {
  return isClause(node) || isStatement(node);
}

export function isEnd(node: SyntaxNode): boolean {
  return node.type === 'end';
}

/**
 * Any SyntaxNode that will enclose a new local scope:
 *      Program, Function, if, for, while
 */
export function isScope(node: SyntaxNode): boolean {
  return isProgram(node) || isFunctionDefinition(node) || isStatement(node);
}

export function isSemicolon(node: SyntaxNode): boolean {
  return node.type === ';' && node.text === ';';
}

export function isNewline(node: SyntaxNode): boolean {
  return node.type === '\n';
}

export function isBlockBreak(node: SyntaxNode): boolean {
  return isEnd(node) || isSemicolon(node) || isNewline(node);
}

export function isString(node: SyntaxNode) {
  return [
    'double_quote_string',
    'single_quote_string',
  ].includes(node.type);
}

export function isStringCharacter(node: SyntaxNode) {
  return [
    "'",
    '"',
  ].includes(node.type);
}

export function isEmptyString(node: SyntaxNode) {
  return isString(node) && node.text.length === 2;
}

/**
 * Checks if a node is fish's end stdin token `--`
 * This is used to signal the end of stdin input, like in the argparse command: `argparse h/help -- $argv`
 * @param {SyntaxNode} node - the node to check
 * @returns  true if the node is the end stdin token
 */
export function isEndStdinCharacter(node: SyntaxNode) {
  return '--' === node.text && node.type === 'word';
}

/**
 * Checks if a node is fish escape sequence token `\` character
 * This token will be used to escape commands which span multiple lines
 */
export function isEscapeSequence(node: SyntaxNode) {
  return node.type === 'escape_sequence';
}

export function isLongOption(node: SyntaxNode): boolean {
  return node.text.startsWith('--') && !isEndStdinCharacter(node);
}

/**
 * node.text !== '-' because `-` this would not be an option... Consider the case:
 * ```
 * cat some_file | nvim -
 * ```
 */
export function isShortOption(node: SyntaxNode): boolean {
  return node.text.startsWith('-') && !isLongOption(node) && node.text !== '-';
}

/**
 * Checks if a node is an option/switch/flag in any of the following formats:
 *    - short options: `-g`, `-f1`, `-f 1`, `-f=2`, `-gx`
 *    - long options: `--global`, `--file`, `--file=1`, `--file 1`
 *    - old unix style flags: `-type`, `-type=file`
 * @param {SyntaxNode} node - the node to check
 * @returns {boolean} true if the node is an option
 */
export function isOption(node: SyntaxNode): boolean {
  if (isEndStdinCharacter(node)) return false;
  return isShortOption(node) || isLongOption(node);
}

/**
 * Recognize a possible option value from syntax: `--flag=value` (the whole
 * argument or its value child) or the argument following `--flag`.
 * This cannot determine whether a flag takes a value; use
 * `isMatchingOptionValue` with an `Option` when that information is known.
 */
export function isOptionValue(node: SyntaxNode): boolean {
  if (!node.isNamed || !node.parent || isEndStdinCharacter(node) || isDefinitionName(node)) return false;

  // New grammars separate the flag, '=' token, and value into children.
  if (isConcatenation(node.parent) && isOption(node.parent)) {
    const equals = node.parent.children.find(child => child.type === '=');
    return !!equals && node.startIndex >= equals.endIndex;
  }

  // Preserve support for both old word arguments and new concatenations.
  if (isOption(node)) {
    return (node.type === 'word' || isConcatenation(node)) && node.text.includes('=');
  }

  const previous = node.previousNamedSibling;
  return !!previous && isOption(previous) && !previous.text.includes('=');
}

/**
 * Checks if a option/switch/flag is formatted: `--flag=value`
 *
 * ---
 * @example tree-sitter input and parse tree
 *
 * ```fish
 * cmd --flag=value
 * ```
 *
 * (program [0:0, 0:16]
 *   (command [0:0, 0:16]
 *     (word [0:0, 0:3] "cmd")
 *     (concatenation [0:4, 0:16]
 *       (word [0:4, 0:10] "--flag")
 *       (= [0:10, 0:11] "=")
 *       (word [0:11, 0:16] "value")
 *     )
 *   )
 *   (; [0:16, 0:16])
 * )
 */
export function isConcatanatedOption(node: SyntaxNode): boolean {
  return isConcatenation(node) && isOption(node);
}

/** careful not to call this on old unix style flags/options */
export function isJoinedShortOption(node: SyntaxNode) {
  if (isLongOption(node)) return false;
  return isShortOption(node) && node.text.slice(1).length > 1;
}

/** careful not to call this on old unix style flags/options */
export function hasShortOptionCharacter(node: SyntaxNode, findChar: string) {
  if (isLongOption(node)) return false;
  return isShortOption(node) && node.text.slice(1).includes(findChar);
}

export { isMatchingOption, findMatchingOptions } from '../parsing/options';

export function isPipe(node: SyntaxNode): boolean {
  return node.type === 'pipe';
}

// Makes sure that the node we are assuming is a variable name (for a command that creates a variable definition from its arguments)
// is not a token that fish uses for other purposes, like `-`, `--`, `\\`, `;`, or `(`
export function isInvalidVariableName(node: SyntaxNode): boolean {
  switch (node.text.trim()) {
    case '':
    case '-':
    case '--':
    case '\\':
    case ';':
    case '(':
      return true; // these are not valid variable names
    default:
      return false; // all other names are valid
  }
}

export function gatherSiblingsTillEol(node: SyntaxNode): SyntaxNode[] {
  const siblings = [];
  let next = node.nextSibling;
  while (next && !isNewline(next)) {
    siblings.push(next);
    next = next.nextSibling;
  }
  return siblings;
}

/*
 * Checks for nodes which should stop the search for
 * command nodes, used in findParentCommand()
 */
export function isBeforeCommand(node: SyntaxNode) {
  return [
    'file_redirect',
    'redirect',
    'redirected_statement',
    'conditional_execution',
    'stream_redirect',
    'pipe',
  ].includes(node.type) || isFunctionDefinition(node) || isStatement(node) || isSemicolon(node) || isNewline(node) || isEnd(node);
}

export function isVariableExpansion(node: SyntaxNode) {
  return node.type === 'variable_expansion';
}
/**
 * Checks for variable expansions that match the variable name, DONT PASS `variableName` with leading `$`
 * @param {SyntaxNode} node - the node to check
 * @param {string} variableName - the name of the variable to check for (`pipestatus`, `status`, `argv`, ...)
 * @returns {boolean} true if the node is a variable expansion matching the name
 */
export function isVariableExpansionWithName(node: SyntaxNode, variableName: string): boolean {
  return node.type === 'variable_expansion' && node.text === `$${variableName}`;
}

export function isVariable(node: SyntaxNode) {
  // the node type is free to read; a definition name needs its parent
  return ['variable_expansion', 'variable_name'].includes(node.type) || isVariableDefinition(node);
}

export function isCompleteFlagCommandName(node: SyntaxNode) {
  if (node.parent && isCommandWithName(node, 'set')) {
    const children = node.parent.childrenForFieldName('arguments').filter(n => !isOption(n));
    if (children && children.at(0)?.equals(node)) {
      return node.text.startsWith('_flag_');
    }
  }
  return false;
}

/**
 * finds the parent command of the current node
 *
 * @param {SyntaxNode} node - the node to check for its parent
 * @returns {SyntaxNode | null} command node or null
 */
export function findPreviousSibling(node?: SyntaxNode): SyntaxNode | null {
  let currentNode: SyntaxNode | null | undefined = node;
  if (!currentNode) {
    return null;
  }
  while (currentNode !== null) {
    if (isCommand(currentNode)) {
      return currentNode;
    }
    currentNode = currentNode.parent;
  }
  return null;
}
/**
 * finds the parent command of the current node
 *
 * @param {SyntaxNode} node - the node to check for its parent
 * @returns {SyntaxNode | null} command node or null
 */
export function findParentCommand(node?: SyntaxNode): SyntaxNode | null {
  let currentNode: SyntaxNode | null | undefined = node;
  if (!currentNode) {
    return null;
  }
  while (currentNode !== null) {
    if (currentNode && isCommand(currentNode)) {
      return currentNode;
    }
    currentNode = currentNode.parent;
  }
  return null;
}

export function isConcatenation(node: SyntaxNode) {
  return node.type === 'concatenation';
}

export function isAliasWithName(node: SyntaxNode, aliasName: string) {
  if (isAliasDefinitionName(node)) {
    return node.text.split('=').at(0) === aliasName;
  }
  return false;
}

export function isAlias(node: SyntaxNode) {
  return isCommandWithName(node, 'alias');
}

export function isExport(node: SyntaxNode) {
  return isCommandWithName(node, 'export');
}
/**
 * finds the parent function of the current node
 *
 * @param {SyntaxNode} node - the node to check for its parent
 * @returns {SyntaxNode | null} command node or null
 */
export function findParentFunction(node?: SyntaxNode): SyntaxNode | null {
  let currentNode: SyntaxNode | null | undefined = node;
  if (!currentNode) {
    return null;
  }
  while (currentNode !== null) {
    if (isFunctionDefinition(currentNode)) {
      return currentNode;
    }
    currentNode = currentNode.parent;
  }
  return null;
}

export function findParentVariableDefinitionKeyword(node?: SyntaxNode): SyntaxNode | null {
  if (!node || !isVariableDefinitionName(node)) return null;
  const currentNode: SyntaxNode | null | undefined = node;
  const parent = currentNode?.parent;
  if (!currentNode || !parent) {
    return null;
  }
  const varKeyword = parent.firstChild?.text.trim() || '';
  if (!varKeyword) {
    return null;
  }
  if (VariableDefinitionKeywords.includes(varKeyword)) {
    return parent;
  }
  return null;
}

export function findForLoopVariable(node: SyntaxNode): SyntaxNode | null {
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (child?.type === 'variable_name') {
      return child;
    }
  }
  return null;
}

/**
 * @param {SyntaxNode} node - finds the node in a fish command that will
 *                            contain the variable definition
 *
 * @return {SyntaxNode | null} variable node that was found
 **/
export function findSetDefinedVariable(node: SyntaxNode): SyntaxNode | null {
  const parent = findParentCommand(node);
  if (!parent) return null;

  // Walk arguments (skips both the command name and any `override_variable`
  // prefix, since neither lives in the `argument` field) and return the first
  // non-flag argument — that's the target variable.
  const args = parent.childrenForFieldName('argument');
  for (const arg of args) {
    if (!arg.text.startsWith('-')) return arg;
  }
  return null;
}

export function hasParent(node: SyntaxNode, callbackfn: (n: SyntaxNode) => boolean) {
  let currentNode: SyntaxNode = node;
  while (currentNode !== null) {
    if (callbackfn(currentNode)) {
      return true;
    }
    currentNode = currentNode.parent!;
  }
  return false;
}

export function findParent(node: SyntaxNode, callbackfn: (n: SyntaxNode) => boolean) {
  let currentNode: SyntaxNode = node;
  while (currentNode !== null) {
    if (callbackfn(currentNode)) {
      return currentNode;
    }
    currentNode = currentNode.parent!;
  }
  return null;
}

/**
 * Find the parent node that matches the callback function, or return the root node of the tree
 */
export function findParentWithFallback(node: SyntaxNode, callbackfn: (n: SyntaxNode) => boolean) {
  let currentNode: SyntaxNode | null = node;
  while (currentNode !== null) {
    if (callbackfn(currentNode)) {
      return currentNode;
    }
    currentNode = currentNode.parent;
  }
  return node.tree.rootNode;
}

/**
 * Checks whether `child` (an immediate child of `block`, where `block` is an
 * `if_statement`, `else_if_clause`, or `while_statement`) belongs to the
 * condition header rather than the body.
 *
 * In Fish, `if`/`else if`/`while` conditions — including any leading `and`/`or`
 * `conditional_execution` siblings chained onto the condition — execute in the
 * enclosing block scope before the statement pushes its own local block.
 */
function isHeaderConditionChild(block: SyntaxNode, child: SyntaxNode): boolean {
  const condition = block.childForFieldName('condition');
  if (!condition) return false;
  if (child.equals(condition)) return true;

  if (child.type !== 'conditional_execution') return false;
  const firstType = child.firstChild?.type;
  if (firstType !== 'and' && firstType !== 'or') return false;

  let cursor: SyntaxNode | null = condition.nextNamedSibling;
  while (cursor) {
    if (cursor.equals(child)) return true;
    if (cursor.type === 'comment') {
      cursor = cursor.nextNamedSibling;
      continue;
    }
    if (
      cursor.type === 'conditional_execution'
      && (cursor.firstChild?.type === 'and' || cursor.firstChild?.type === 'or')
    ) {
      cursor = cursor.nextNamedSibling;
      continue;
    }
    break;
  }
  return false;
}

/**
 * Finds the nearest enclosing local scope node (`isScope`) for `node`, skipping
 * any `if_statement` or `while_statement` whose condition header contains `node`
 * (since condition expressions evaluate in the enclosing scope before the block
 * scope is entered).
 */
export function findParentScope(node: SyntaxNode): SyntaxNode {
  let current: SyntaxNode | null = node;
  let previousChild: SyntaxNode | null = null;
  let skipEnclosingIf = false;

  while (current !== null) {
    if (previousChild && current.type === 'else_if_clause' && isHeaderConditionChild(current, previousChild)) {
      skipEnclosingIf = true;
    } else if (current.type === 'if_statement') {
      const inCondition = skipEnclosingIf || previousChild !== null && isHeaderConditionChild(current, previousChild);
      skipEnclosingIf = false;
      if (!inCondition) return current;
    } else if (current.type === 'while_statement') {
      if (!previousChild || !isHeaderConditionChild(current, previousChild)) {
        return current;
      }
    } else if (isScope(current)) {
      return current;
    }

    previousChild = current;
    current = current.parent;
  }
  return node.tree.rootNode;
}

export function hasParentFunction(node: SyntaxNode) {
  let currentNode: SyntaxNode = node;
  while (currentNode !== null) {
    if (isFunctionDefinition(currentNode) || currentNode.type === 'function') {
      return true;
    }
    if (currentNode.parent === null) {
      return false;
    }
    currentNode = currentNode?.parent;
  }
  return false;
}

export function findFunctionScope(node: SyntaxNode) {
  while (node.parent !== null) {
    if (isFunctionDefinition(node)) {
      return node;
    }
    node = node.parent;
  }
  return node;
}

// node1 encloses node2
export function scopeCheck(node1: SyntaxNode, node2: SyntaxNode): boolean {
  const scope1 = findFunctionScope(node1);
  const scope2 = findFunctionScope(node2);
  if (isProgram(scope1)) {
    return true;
  }
  return scope1 === scope2;
}

export function wordNodeIsCommand(node: SyntaxNode) {
  if (node.type !== 'word') return false;
  if (!node.parent || !isCommand(node.parent)) return false;
  const name = getCommandNameNode(node.parent);
  return !!name && name.equals(node);
}

export function isSwitchStatement(node: SyntaxNode) {
  return node.type === 'switch_statement';
}

export function isCaseClause(node: SyntaxNode) {
  return node.type === 'case_clause';
}

export function isReturn(node: SyntaxNode) {
  return node.type === 'return' && node.firstChild?.text === 'return';
}

export function isExit(node: SyntaxNode) {
  return isCommandWithName(node, 'exit');
}

export function isConditionalCommand(node: SyntaxNode) {
  return node.type === 'conditional_execution';
}

export function isCommandFlag(node: SyntaxNode) {
  return [
    'test_option',
    'word',
    'escape_sequence',
  ].includes(node.type) || node.text.startsWith('-') || findParentCommand(node) !== null;
}

export function isRegexArgument(n: SyntaxNode): boolean {
  return n.text === '--regex' || n.text === '-r';
}

export function isUnmatchedStringCharacter(node: SyntaxNode) {
  if (!isStringCharacter(node)) {
    return false;
  }
  if (node.parent && isString(node.parent)) {
    return false;
  }
  return true;
}

export function isPartialForLoop(node: SyntaxNode) {
  const semiCompleteForLoop = ['for', 'i', 'in', '_'];
  const errorNode = node.parent;
  if (node.text === 'for' && node.type === 'for') {
    if (!errorNode) {
      return true;
    }
    if (getLeafNodes(errorNode).length < semiCompleteForLoop.length) {
      return true;
    }
    return false;
  }
  if (!errorNode) {
    return false;
  }
  return (
    errorNode.hasError &&
    errorNode.text.startsWith('for') &&
    !errorNode.text.includes(' in ')
  );
}

export function isInlineComment(node: SyntaxNode) {
  if (!isComment(node)) return false;
  const previousSibling: SyntaxNode | undefined | null = node.previousNamedSibling;
  if (!previousSibling) return false;
  return previousSibling?.startPosition.row === node.startPosition.row && previousSibling?.type !== 'comment';
}

export function isCommandWithName(node: SyntaxNode, ...commandNames: string[]) {
  if (node.type !== 'command') return false;
  const name = getCommandNameText(node);
  return !!name && commandNames.includes(name);
}

/**
 * An argparse spec with a validation script: `'n/num=!_validate_int --min 0'`.
 * It defines the flag and runs the script after `!`, which only a single-quoted
 * spec can hold.
 */
export function isArgparseValidationSpec(node: SyntaxNode) {
  if (node.type !== 'single_quote_string') return false;
  const command = findParentCommand(node);
  return !!command && isCommandWithName(command, 'argparse')
    && FishString.argparseValidationOffset(FishString.fromNode(node)) > 0;
}

export function isArgumentThatCanContainCommandCalls(node: SyntaxNode) {
  // also a definition name (the flag), so it's checked before those are rejected
  if (isArgparseValidationSpec(node)) return true;
  if (
    isDefinitionName(node)
    || isCommand(node)
    || isCommandName(node)
    || !node.isNamed
  ) return false;
  // if (!isString(node) || node.type !== 'word') return false;
  const parent = findParent(node, (n) => isCommand(n) || isFunctionDefinition(n));
  if (!parent) return false;
  if (isFunctionDefinition(parent)) {
    return isMatchingOptionValue(node, Option.create('-w', '--wraps').withValue());
  }
  const commandName = getCommandNameText(parent);
  if (!commandName) return false;
  switch (commandName) {
    case 'complete':
      return isMatchingOptionValue(node, Option.create('-w', '--wraps').withValue())
        || isMatchingOptionValue(node, Option.create('-c', '--command').withValue())
        ||
        isMatchingOptionValue(node, Option.create('-a', '--arguments').withValue())
        && node.text.includes('(')
        && node.text.includes(')')

        || isMatchingOptionValue(node, Option.create('-n', '--condition').withValue());
    case 'export':
    case 'alias':
    case 'bind':
      return true;
    case 'abbr':
      return isMatchingOptionValue(node, Option.create('-f', '--function').withValue())
        || isMatchingOptionValue(node, Option.create('-c', '--command').withValue());
    case 'argparse':
      return isMatchingOptionValue(node, Option.create('-n', '--name').withValue());
    default:
      return false;
  }
}

export function isStringWithCommandCall(node: SyntaxNode) {
  if (!isString(node)) return false;

  // currently there is only TWO different types parent nodes, that we consider some
  //of their string children to contain references to command/function calls
  const parent = findParent(node, (n) => isFunctionDefinition(n) || isCommand(n));
  if (!parent) return false;

  // when a function definition contains the `--wraps`/`-w` option,
  if (isFunctionDefinition(parent)) {
    return isMatchingOptionOrOptionValue(node, Option.create('-w', '--wraps').withValue());
  }

  // when a command is `complete`, `alias`, or `bind` command, we check for the options that are allowed
  if (isCommand(parent)) {
    const parentCommandName = getCommandNameText(parent);
    if (!parentCommandName) return false;
    switch (parentCommandName) {
      case 'complete':
        return isMatchingOptionOrOptionValue(node, Option.create('-w', '--wraps').withValue())
          || isMatchingOptionOrOptionValue(node, Option.create('-c', '--command').withValue())
          || isMatchingOptionOrOptionValue(node, Option.create('-a', '--arguments').withValue())
          || isMatchingOptionOrOptionValue(node, Option.create('-n', '--condition').withValue());
      // note: both of these cases are considered matches since any node string argument
      //       passed in must be an argument after the "definition" node
      case 'alias':
      case 'bind':
        return true;
      case 'abbr':
        return isMatchingOptionOrOptionValue(node, Option.create('-f', '--function').withValue());
    }
  }
  return false;
}

export function isReturnStatusNumber(node: SyntaxNode) {
  if (node.type !== 'integer') return false;
  const parent = node.parent;
  if (!parent) return false;
  return parent.type === 'return';
}

export function isConcatenatedValue(node: SyntaxNode) {
  if (!['word', 'variable_expansion', 'brace_expansion', 'integer', 'concatenation'].includes(node.type)) return false;
  if (node.type === 'concatenation') return true;
  const parent = findParent(node, isConcatenation);
  if (!parent) return false;
  return true;
}

export function isBraceExpansion(node: SyntaxNode) {
  return node.type === 'brace_expansion';
}

/**
 * Check if a node represents a file path (with filename modifier)
 * This matches the exact logic from the original addPathTokensToArray function.
 *
 * Matches:
 * - Absolute paths with file extensions that don't end with /: /path/to/file.txt
 * - Relative filenames with extensions (no path separators): config.fish, file.txt
 */
export function isFilepath(node: SyntaxNode): boolean {
  // home_dir_expansion nodes are always treated as directory paths in the original
  if (node.type === 'home_dir_expansion') {
    return false;
  }

  if (node.type !== 'word') {
    return false;
  }

  const text = node.text;

  // Detect absolute paths that start with /
  if (text.match(/^\/[a-zA-Z0-9_\-\/\.]+/)) {
    // Original logic: it's a filename if it has an extension AND doesn't end with /
    const hasExtension = text.match(/\.[a-zA-Z0-9]+$/);
    const endsWithSlash = text.endsWith('/');
    return hasExtension !== null && !endsWithSlash;
  }

  // Detect relative paths with file extensions (no leading slash or ~)
  // Pattern: word characters, dash, underscore, then dot, then extension
  if (text.match(/^[a-zA-Z0-9_\-]+\.[a-zA-Z0-9]+$/)) {
    return true;
  }

  return false;
}

/**
 * Check if a node represents a directory path (with path modifier)
 * This matches the exact logic from the original addPathTokensToArray function.
 *
 * Matches:
 * - Absolute paths without file extension or ending with /: /path/to/dir, /usr/bin/
 * - Home directory paths: ~, ~/dir, ~/path/to/dir
 * - home_dir_expansion nodes
 */
export function isDirectoryPath(node: SyntaxNode): boolean {
  // home_dir_expansion nodes are always directory paths
  if (node.type === 'home_dir_expansion') {
    return true;
  }

  if (node.type !== 'word') {
    return false;
  }

  const text = node.text;

  // Detect home directory paths: ~ or ~/something
  if (text.match(/^~(\/[a-zA-Z0-9_\-\/\.]*)?$/)) {
    return true;
  }

  // Detect absolute paths that start with /
  if (text.match(/^\/[a-zA-Z0-9_\-\/\.]+/)) {
    // Original logic: it's a directory path if it's NOT a filename
    // A filename has an extension AND doesn't end with /
    const hasExtension = text.match(/\.[a-zA-Z0-9]+$/);
    const endsWithSlash = text.endsWith('/');
    const isFilename = hasExtension !== null && !endsWithSlash;
    return !isFilename;
  }

  return false;
}

/**
 * Check if a node represents any kind of path (file or directory)
 */
export function isPathNode(node: SyntaxNode): boolean {
  return isFilepath(node) || isDirectoryPath(node) || node.text.includes('/') && node.type === 'word';
}

export function isBuiltin(node: SyntaxNode) {
  return isCommandWithName(node, ...BuiltInList);
}

export function isCompleteCommandName(node: SyntaxNode) {
  if (!node.parent || !isCommand(node.parent)) return false;
  if (!isCommandWithName(node.parent, 'complete')) return false;
  const previousSibling = node.previousNamedSibling;
  if (!previousSibling) return false;
  if (isMatchingOption(previousSibling, Option.create('-c', '--command').withValue())) {
    return !isOption(node);
  }
  return false;
}

/**
 * Checks if a command name is a built-in fish command
 */
export function isBuiltinCommand(node: SyntaxNode): boolean {
  if (!isCommand(node)) return false;

  const commandName = getCommandNameNode(node);
  if (!commandName || !isCommandName(commandName)) return false;

  return checkBuiltinName(commandName.text);
}

/**
 * Checks if a node is a redirection (stream_redirect or file_redirect)
 */
export function isRedirect(n: SyntaxNode): boolean {
  // current grammar names we care about
  return n.type === 'stream_redirect' || n.type === 'file_redirect';
}

/**
 * For file_redirect, return only the operator child (direction)
 * For stream_redirect, return the whole node (covers cases like >&2)
 *
 * If the grammar changes (e.g. adds a specific child for stream_redirect),
 * just swap the logic here without touching the handler.
 */
export function getRedirectOperatorNode(n: SyntaxNode): SyntaxNode | null {
  if (n.type === 'file_redirect') {
    // Tree-sitter fish exposes the operator as a named child of type "direction"
    // Example from your AST:
    // (file_redirect
    //   operator: (direction) ; [1, 12] - [1, 13]
    //   destination: (word))
    const op = n.namedChildren.find((c) => c.type === 'direction');
    return op ?? null;
  }

  if (n.type === 'stream_redirect') {
    // Example from your AST (no child details shown):
    // redirect: (stream_redirect) ; [0, 12] - [0, 15]   -> ">&2"
    // Using the whole node as the operator token meets your requirement
    return n;
  }

  return null;
}

/**
 * Returns the full operator text for a redirect, handling the `<?` edge case.
 *
 * Tree-sitter fish parses `<?` as `direction('<') + word('?')` and treats the
 * `?` as the (possibly-empty) destination — so `getRedirectOperatorNode` only
 * returns `<`. This helper looks for that pattern and yields `<?` instead.
 *
 * Accepts the redirect node itself OR any child of one; returns null otherwise.
 */
export function getRedirectOperatorText(n: SyntaxNode): string | null {
  const redirectNode =
    n.type === 'file_redirect' || n.type === 'stream_redirect'
      ? n
      : n.parent && (n.parent.type === 'file_redirect' || n.parent.type === 'stream_redirect')
        ? n.parent
        : null;

  if (!redirectNode) return null;

  if (redirectNode.type === 'stream_redirect') return redirectNode.text;

  const direction = redirectNode.namedChildren.find((c) => c.type === 'direction');
  if (!direction) return null;

  // `<?` edge case: parser splits into direction('<') + word('?')
  if (direction.text === '<') {
    const next = direction.nextNamedSibling;
    if (next && next.type === 'word' && next.text === '?') return '<?';
  }

  return direction.text;
}
