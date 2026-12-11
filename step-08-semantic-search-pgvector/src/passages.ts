// One passage per numbered rule, with the line it sits on in the file, so an answer can cite it. No imports.
export function splitRules(text: string): { line: number; content: string }[] {
  const passages = text.split("\n").flatMap((row, index) => {
    const rule = /^\s*\d+\.\s+(.*\S)/.exec(row);
    return rule ? [{ line: index + 1, content: rule[1] }] : [];
  });
  if (passages.length === 0) throw new Error("No numbered rules found. Write each rule on one line, starting like \"1. \".");
  const long = passages.find((p) => p.content.length > 2000);
  if (long) throw new Error(`The rule on line ${long.line} is over 2,000 characters.`);
  return passages;
}
