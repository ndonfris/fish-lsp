import { Analyzer, analyzer } from '../src/analyze';
import { config, getDefaultConfiguration } from '../src/config';
import { ErrorCodes } from '../src/diagnostics/error-codes';
import { getDiagnosticsAsync } from '../src/diagnostics/validate';
import { logger } from '../src/logger';
import { initializeParser } from '../src/parser';
import { setupProcessEnvExecFile } from '../src/utils/process-env';
import { createFakeLspDocument, setLogger } from './helpers';

describe('issue #202 – variable definitions in `if` / `else if` / `while` conditions', () => {
  setLogger();

  beforeEach(async () => {
    logger.setSilent();
    await setupProcessEnvExecFile();
    await initializeParser();
    await Analyzer.initialize();
    Object.assign(config, getDefaultConfiguration());
    config.fish_lsp_diagnostic_disable_error_codes = [ErrorCodes.unknownCommand];
  });

  afterEach(() => {
    Object.assign(config, getDefaultConfiguration());
    logger.setSilent(true);
  });

  async function analyzeAndGetDiagnostics(uri: string, content: string) {
    const doc = createFakeLspDocument(uri, content);
    const { root, document } = analyzer.ensureCachedDocument(doc).ensureParsed();
    const diagnostics = await getDiagnosticsAsync(root, document);
    return {
      document,
      root,
      diagnostics: diagnostics.map(d => ({
        code: d.code,
        text: document.getText(d.range),
      })),
    };
  }

  it('does not report 4004 for `if not set VCS (repo vcs kind)` when `$VCS` is used after `end`', async () => {
    const code = [
      '# `repo` is on the path',
      'if not set VCS (repo vcs kind)',
      '    echo "This does not appear to be a recognizable repo."',
      '    return',
      'end',
      'echo $VCS',
    ].join('\n');

    const { document, diagnostics } = await analyzeAndGetDiagnostics('file:///workspace/example.fish', code);
    expect(diagnostics).not.toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'VCS',
    });

    const vcsSymbol = analyzer.getFlatDocumentSymbols(document.uri).find(s => s.name === 'VCS');
    expect(vcsSymbol).toBeDefined();
    expect(vcsSymbol!.scopeNode.type).toBe('program');

    const refs = analyzer.getReferences(document, vcsSymbol!.selectionRange.start);
    expect(refs.some(loc => loc.range.start.line === 5)).toBe(true);

    const defs = analyzer.getDefinitionLocation(document, { line: 5, character: 6 });
    expect(defs).toHaveLength(1);
    expect(defs[0]?.range.start).toEqual(vcsSymbol!.selectionRange.start);
  });

  it('scopes `set -l` in `if` and `else if` conditions inside a function to the enclosing function', async () => {
    const code = [
      'function check_vcs',
      '    if not set -l VCS (repo vcs kind)',
      '        return 1',
      '    else if not set -l branch (git branch --show-current)',
      '        return 1',
      '    end',
      '    echo $VCS $branch',
      'end',
      'check_vcs',
    ].join('\n');

    const { document, diagnostics } = await analyzeAndGetDiagnostics('file:///tmp/check_vcs.fish', code);
    expect(diagnostics).not.toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'VCS',
    });
    expect(diagnostics).not.toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'branch',
    });

    const symbols = analyzer.getFlatDocumentSymbols(document.uri);
    expect(symbols.find(s => s.name === 'VCS')?.scopeNode.type).toBe('function_definition');
    expect(symbols.find(s => s.name === 'branch')?.scopeNode.type).toBe('function_definition');
  });

  it('scopes variables in chained `; and` / `; or` condition clauses outside the `if_statement`', async () => {
    const code = [
      'if set -q guard; or not set VCS (repo vcs kind)',
      '    return',
      'end',
      'echo $VCS',
    ].join('\n');

    const { document, diagnostics } = await analyzeAndGetDiagnostics('file:///tmp/chained_cond.fish', code);
    expect(diagnostics).not.toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'VCS',
    });

    const vcsSymbol = analyzer.getFlatDocumentSymbols(document.uri).find(s => s.name === 'VCS');
    expect(vcsSymbol?.scopeNode.type).toBe('program');
  });

  it('scopes nested `if` condition variables to the outer enclosing block, not the inner `if` or `program`', async () => {
    const code = [
      'if test -n "$argv"',
      '    if not set -l inner_var (cmd)',
      '        return',
      '    end',
      '    echo $inner_var',
      'end',
    ].join('\n');

    const { document, diagnostics } = await analyzeAndGetDiagnostics('file:///tmp/nested_if_cond.fish', code);
    expect(diagnostics).not.toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'inner_var',
    });

    const innerVar = analyzer.getFlatDocumentSymbols(document.uri).find(s => s.name === 'inner_var');
    expect(innerVar).toBeDefined();
    expect(innerVar!.scopeNode.type).toBe('if_statement');
    expect(innerVar!.scopeNode.startPosition.row).toBe(0);
  });

  it('handles `read -l` in `if`/`while` conditions and `string match -rq` in `if` conditions', async () => {
    const code = [
      'if not read -l line',
      '    return',
      'end',
      'echo $line',
      'while read -l item',
      '    echo $item',
      'end',
      'echo $item',
      'if not string match -rq \'(?<cap>\\w+)\' $line',
      '    return',
      'end',
      'echo $cap',
    ].join('\n');

    const { diagnostics } = await analyzeAndGetDiagnostics('file:///tmp/read_string_cond.fish', code);
    for (const name of ['line', 'item', 'cap']) {
      expect(diagnostics).not.toContainEqual({
        code: ErrorCodes.unusedLocalDefinition,
        text: name,
      });
    }
  });

  it('still reports 4004 when a variable set in an `if` condition is never used', async () => {
    const code = [
      'if not set VCS (repo vcs kind)',
      '    return',
      'end',
    ].join('\n');

    const { diagnostics } = await analyzeAndGetDiagnostics('file:///tmp/unused_cond_var.fish', code);
    expect(diagnostics).toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'VCS',
    });
  });

  it('keeps `set -l` inside an `if` body block-scoped to that `if_statement`', async () => {
    const code = [
      'if test -n "$argv"',
      '    set -l body_var value',
      'end',
      'echo $body_var',
    ].join('\n');

    const { document, diagnostics } = await analyzeAndGetDiagnostics('file:///tmp/if_body_local.fish', code);
    expect(diagnostics).toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'body_var',
    });

    const bodyVar = analyzer.getFlatDocumentSymbols(document.uri).find(s => s.name === 'body_var');
    expect(bodyVar?.scopeNode.type).toBe('if_statement');
  });

  it('keeps `and` statements inside an `if` body block-scoped to that `if_statement`', async () => {
    const code = [
      'if test -n "$argv"',
      '    set -l first_var 1',
      '    and set -l second_var 2',
      'end',
      'echo $first_var $second_var',
    ].join('\n');

    const { diagnostics } = await analyzeAndGetDiagnostics('file:///tmp/if_body_and.fish', code);
    expect(diagnostics).toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'first_var',
    });
    expect(diagnostics).toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'second_var',
    });
  });

  it('scopes variables in `||` / `&&` condition expressions outside the `if_statement`', async () => {
    const code = [
      'if set -q guard || not set VCS (repo vcs kind)',
      '    return',
      'end',
      'echo $VCS',
    ].join('\n');

    const { document, diagnostics } = await analyzeAndGetDiagnostics('file:///tmp/or_cond.fish', code);
    expect(diagnostics).not.toContainEqual({
      code: ErrorCodes.unusedLocalDefinition,
      text: 'VCS',
    });

    const vcsSymbol = analyzer.getFlatDocumentSymbols(document.uri).find(s => s.name === 'VCS');
    expect(vcsSymbol?.scopeNode.type).toBe('program');
  });

  it('recognizes `set -e` inside a later `if` condition as erasing in the enclosing scope', async () => {
    const code = [
      'set -l foo 1',
      'if set -e foo',
      '    echo erased',
      'end',
      'echo $foo',
    ].join('\n');

    const { document } = await analyzeAndGetDiagnostics('file:///tmp/erase_in_cond.fish', code);
    const fooSymbol = analyzer.getFlatDocumentSymbols(document.uri).find(s => s.name === 'foo');
    expect(fooSymbol).toBeDefined();
    expect(fooSymbol!.isWithinDefinitionLifetime({ line: 4, character: 6 })).toBe(false);
  });
});
