const plainText = new Set([
  "", "text", "txt", "plain", "plaintext", "raw", "log", "logs", "ascii", "tree", "output", "console",
]);

const aliases = new Map([
  ["rs", "rust"], ["py", "python"], ["rb", "ruby"],
  ["sh", "bash"], ["shell", "bash"], ["zsh", "bash"],
  ["yml", "yaml"], ["md", "markdown"], ["js", "javascript"], ["ts", "typescript"],
  ["dockerfile", "docker"], ["objc", "objectivec"],
]);

export interface FenceLanguageInfo {
  displayLabel: string;
  highlightLanguage: string | null;
}

export function classifyCodeFenceLanguage(raw?: string | null): FenceLanguageInfo {
  const language = (raw ?? "").trim().toLowerCase();
  return {
    displayLabel: language || "text",
    highlightLanguage: plainText.has(language) ? null : aliases.get(language) ?? language,
  };
}
