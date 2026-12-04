/* eslint-disable regexp/no-misleading-capturing-group, regexp/optimal-quantifier-concatenation */
import type * as vscode from 'vscode'

// Helper function to find the line number of a @foreach declaration for a given variable
export function findForeachDeclarationForVariable(document: vscode.TextDocument, currentLine: number, variableName: string): number | null {
  const foreachRegex = /@foreach\s*\(([^)]+)\s+as\s+(\w+)(?:\s*,\s*(\w+))?\s*\)/

  // Look for @foreach in current and previous lines (up to 10 lines back)
  for (let i = 0; i <= 10; i++) {
    const lineIndex = currentLine - i
    if (lineIndex < 0)
      break

    const line = document.lineAt(lineIndex).text
    const foreachMatch = line.match(foreachRegex)
    if (foreachMatch && foreachMatch[2].trim() === variableName) {
      return lineIndex
    }
  }

  return null
}
