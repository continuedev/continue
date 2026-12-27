import * as vscode from "vscode";

/**
 * Opens text as an untitled document: it is the person's to edit and save, and
 * nothing is written to disk until they do. A language this editor does not
 * have leaves the document as plain text.
 */
export async function openUntitledDocument(
  content: string,
  languageId: string,
): Promise<void> {
  const known = await vscode.languages.getLanguages();
  const document = await vscode.workspace.openTextDocument({
    content,
    language: known.includes(languageId) ? languageId : "plaintext",
  });
  await vscode.window.showTextDocument(document, { preview: false });
}
