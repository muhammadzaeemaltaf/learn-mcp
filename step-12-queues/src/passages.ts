// One passage per numbered rule, with the line it sits on in the file, so an answer can cite it. No imports.
export function splitRules(text: string): { line: number; content: string }[] {
  const passages = text.split("\n").flatMap((row, index) => {
    const rule = /^\s*\d+\.\s+(.*\S)/.exec(row);
    if (rule) return [{ line: index + 1, content: rule[1] }];
    // Skipping any other text would lose it without a word, such as the second half of a wrapped rule.
    if (row.trim() && !row.startsWith("#")) throw new Error(`Line ${index + 1} is not a numbered rule. Put each rule on one line; only blank lines and # headings may sit between them.`);
    return [];
  });
  if (passages.length === 0) throw new Error("No numbered rules found. Write each rule on one line, starting like \"1. \".");
  const long = passages.find((p) => p.content.length > 2000);
  if (long) throw new Error(`The rule on line ${long.line} is over 2,000 characters.`);
  return passages;
}
