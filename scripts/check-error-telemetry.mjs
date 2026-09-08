import { readdir, readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import ts from 'typescript';

const EXCLUDED_FILES = new Set([
  'telemetry.js',
  'telemetry-config.js',
  'telemetry-config.template.js',
]);

async function collectJavaScriptFiles(root) {
  const files = [];
  async function visit(directory) {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.isFile() && /\.(?:m?js)$/.test(entry.name) && !EXCLUDED_FILES.has(entry.name)) {
        files.push(path);
      }
    }
  }
  await visit(resolve(root));
  return files;
}

function containsCapture(sourceFile, node) {
  let found = false;
  function visit(current) {
    if (found) return;
    if (ts.isCallExpression(current)) {
      const expression = current.expression.getText(sourceFile);
      if (/^(?:window\.)?ThienUyTelemetry\.capture$/.test(expression)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(current, visit);
  }
  visit(node);
  return found;
}

function callbackContainsCapture(sourceFile, node) {
  if (ts.isFunctionLike(node)) return containsCapture(sourceFile, node.body ?? node);
  return containsCapture(sourceFile, node);
}

function scanFile(path, sourceText) {
  const sourceFile = ts.createSourceFile(path, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const issues = [];
  function visit(node) {
    if (ts.isCatchClause(node) && !containsCapture(sourceFile, node.block)) {
      const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      issues.push({
        path,
        line: position.line + 1,
        code: 'UNCAPTURED_CATCH',
        detail: 'catch boundary must call window.ThienUyTelemetry.capture before recovery or rethrow',
      });
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'catch') {
      for (const argument of node.arguments) {
        if (ts.isFunctionLike(argument) && !callbackContainsCapture(sourceFile, argument)) {
          const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          issues.push({
            path,
            line: position.line + 1,
            code: 'UNCAPTURED_PROMISE_REJECTION',
            detail: 'promise rejection boundary must call window.ThienUyTelemetry.capture before recovery',
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return issues;
}

export async function checkErrorTelemetry(rootPath) {
  const issues = [];
  for (const path of await collectJavaScriptFiles(rootPath)) {
    issues.push(...scanFile(path, await readFile(path, 'utf8')));
  }
  return issues;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const root = process.argv[2] ?? 'site';
  checkErrorTelemetry(root).then((issues) => {
    if (issues.length) {
      for (const issue of issues) process.stderr.write(`${issue.code} ${relative(process.cwd(), issue.path)}:${issue.line}: ${issue.detail}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`ERROR_TELEMETRY_PASS ${root}\n`);
  }).catch((error) => {
    process.stderr.write(`error telemetry check failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
