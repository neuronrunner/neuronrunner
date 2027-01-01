import type { InlineDiffSegment } from "@/lib/pr-diff-utils";

export type SyntaxTokenKind =
  | "plain"
  | "keyword"
  | "string"
  | "comment"
  | "number"
  | "type"
  | "function"
  | "property"
  | "tag";

export interface SyntaxToken {
  text: string;
  kind: SyntaxTokenKind;
}

export interface StyledDiffSpan {
  text: string;
  kind: SyntaxTokenKind;
  changed: boolean;
}

type LangFamily = "js" | "jsx" | "py" | "rust" | "go" | "json" | "css" | "html" | "sh" | "sql" | "yaml" | "plain";

export function detectLanguageFamily(filename: string): LangFamily {
  const lower = filename.toLowerCase();
  const base = lower.split("/").pop() || lower;
  const ext = base.includes(".") ? base.split(".").pop() || "" : "";
  if (/^dockerfile(?:\.|$)/i.test(base)) return "sh";
  if (ext === "tsx" || ext === "jsx") return "jsx";
  if (["ts", "js", "mjs", "cjs", "mts", "cts", "java", "kt", "cs", "cpp", "c", "h", "swift"].includes(ext)) {
    return "js";
  }
  if (["py", "pyi"].includes(ext)) return "py";
  if (ext === "rs") return "rust";
  if (ext === "go") return "go";
  if (["json", "jsonc"].includes(ext)) return "json";
  if (["css", "scss", "less"].includes(ext)) return "css";
  if (["html", "htm", "xml", "svg", "vue"].includes(ext)) return "html";
  if (["sh", "bash", "zsh"].includes(ext)) return "sh";
  if (ext === "sql") return "sql";
  if (["yml", "yaml", "toml"].includes(ext)) return "yaml";
  return "plain";
}

const JS_KEYWORDS = new Set([
  "import", "export", "from", "default", "const", "let", "var", "function", "return", "if", "else",
  "switch", "case", "break", "continue", "for", "while", "do", "try", "catch", "finally", "throw",
  "new", "class", "extends", "implements", "interface", "type", "enum", "async", "await", "yield",
  "typeof", "instanceof", "in", "of", "as", "is", "keyof", "readonly", "public", "private",
  "protected", "static", "abstract", "true", "false", "null", "undefined", "void", "this", "super",
]);

const KEYWORDS: Record<Exclude<LangFamily, "plain" | "json" | "html" | "css" | "yaml">, Set<string>> = {
  js: JS_KEYWORDS,
  jsx: JS_KEYWORDS,
  py: new Set([
    "def", "class", "return", "if", "elif", "else", "for", "while", "break", "continue", "pass",
    "import", "from", "as", "try", "except", "finally", "raise", "with", "yield", "lambda", "async",
    "await", "and", "or", "not", "in", "is", "None", "True", "False", "self", "cls", "global", "nonlocal",
  ]),
  rust: new Set([
    "fn", "let", "mut", "const", "pub", "struct", "enum", "impl", "trait", "for", "in", "while",
    "loop", "if", "else", "match", "return", "break", "continue", "use", "mod", "crate", "super",
    "self", "Self", "async", "await", "move", "ref", "where", "type", "unsafe", "true", "false",
  ]),
  go: new Set([
    "package", "import", "func", "return", "var", "const", "type", "struct", "interface", "map",
    "chan", "if", "else", "for", "range", "switch", "case", "default", "break", "continue", "go",
    "defer", "select", "nil", "true", "false", "error", "string", "int", "bool", "byte",
  ]),
  sh: new Set([
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case", "esac",
    "function", "return", "export", "local", "readonly", "set", "exit", "echo", "cd", "FROM",
    "RUN", "COPY", "WORKDIR", "ENV", "EXPOSE", "CMD", "ENTRYPOINT", "ARG",
  ]),
  sql: new Set([
    "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "ON", "AND", "OR", "NOT",
    "IN", "IS", "NULL", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "ALTER",
    "DROP", "TABLE", "INDEX", "ORDER", "BY", "GROUP", "HAVING", "LIMIT", "OFFSET", "AS", "DISTINCT",
    "select", "from", "where", "join", "left", "right", "inner", "on", "and", "or", "not", "null",
    "insert", "into", "values", "update", "set", "delete", "create", "table", "order", "by", "limit", "as",
  ]),
};

const MAX_HIGHLIGHT_LEN = 500;
const REGEX_PREV_CHAR_RE = /[=(:,[!&|?;{+\-~*%^<>]$/;

export function tokenizeCodeLine(line: string, filename: string): SyntaxToken[] {
  if (!line) return [];
  const lang = detectLanguageFamily(filename);
  if (lang === "plain" || line.length > MAX_HIGHLIGHT_LEN) {
    return [{ text: line, kind: "plain" }];
  }

  const isJsLike = lang === "js" || lang === "jsx";
  const tokens: SyntaxToken[] = [];
  let i = 0;
  const n = line.length;

  const push = (text: string, kind: SyntaxTokenKind) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ text, kind });
  };

  while (i < n) {
    const ch = line[i];
    const next = line[i + 1];
    const prevChar = i > 0 ? line[i - 1] : "";

    // Comments
    if (
      ((isJsLike || lang === "rust" || lang === "go" || lang === "css") &&
        ch === "/" &&
        next === "/" &&
        prevChar !== ":") ||
      ((lang === "py" || lang === "sh" || lang === "yaml") &&
        ch === "#" &&
        (i === 0 || /\s/.test(prevChar))) ||
      (lang === "sql" && ch === "-" && next === "-")
    ) {
      push(line.slice(i), "comment");
      break;
    }

    // Block comment inline /* ... */
    if ((isJsLike || lang === "rust" || lang === "go" || lang === "css") && ch === "/" && next === "*") {
      const end = line.indexOf("*/", i + 2);
      if (end === -1) {
        push(line.slice(i), "comment");
        break;
      }
      push(line.slice(i, end + 2), "comment");
      i = end + 2;
      continue;
    }

    // JS/TS regex literal (only after operator/delimiter/start-of-line)
    if (isJsLike && ch === "/" && next && next !== "/" && next !== "*") {
      const beforeTrim = line.slice(0, i).trimEnd();
      const canStartRegex =
        beforeTrim === "" ||
        REGEX_PREV_CHAR_RE.test(beforeTrim) ||
        /\b(?:return|case|throw|in|of|typeof|new)$/.test(beforeTrim);
      if (canStartRegex) {
        let j = i + 1;
        let inCharClass = false;
        let closed = false;
        while (j < n) {
          if (line[j] === "\\" && j + 1 < n) {
            j += 2;
            continue;
          }
          if (line[j] === "[") inCharClass = true;
          else if (line[j] === "]") inCharClass = false;
          else if (line[j] === "/" && !inCharClass) {
            j += 1;
            while (j < n && /[a-z]/i.test(line[j])) j += 1;
            closed = true;
            break;
          }
          j += 1;
        }
        if (closed) {
          push(line.slice(i, j), "string");
          i = j;
          continue;
        }
      }
    }

    // Rust lifetimes ('a, 'static) vs single-char literals ('x', '\n')
    if (lang === "rust" && ch === "'") {
      const charLit = /^'(?:\\.|[^'\\])'/.exec(line.slice(i));
      if (charLit) {
        push(charLit[0], "string");
        i += charLit[0].length;
        continue;
      }
      const lifetime = /^'[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(i));
      if (lifetime) {
        push(lifetime[0], "type");
        i += lifetime[0].length;
        continue;
      }
      push(ch, "plain");
      i += 1;
      continue;
    }

    // Strings: ', ", ` (avoid contractions like Don't in JSX prose)
    if (
      ch === '"' ||
      (ch === "'" && !(lang === "jsx" && /[A-Za-z]/.test(prevChar) && /[A-Za-z]/.test(next || ""))) ||
      (ch === "`" && (isJsLike || lang === "go" || lang === "sh"))
    ) {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (line[j] === "\\" && j + 1 < n) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      const strText = line.slice(i, j);
      if (lang === "json" && quote === '"' && line.slice(j).trimStart().startsWith(":")) {
        push(strText, "property");
      } else {
        push(strText, "string");
      }
      i = j;
      continue;
    }

    // HTML & JSX tag names
    if ((lang === "html" || lang === "jsx") && ch === "<") {
      const m = /^<\/?[A-Za-z][A-Za-z0-9.:-]*/.exec(line.slice(i));
      if (m) {
        push(m[0], "tag");
        i += m[0].length;
        continue;
      }
    }

    // YAML keys before ":"
    if (lang === "yaml" && i === 0) {
      const m = /^(\s*)([A-Za-z0-9_.-]+)(\s*:)/.exec(line);
      if (m) {
        if (m[1]) push(m[1], "plain");
        push(m[2], "property");
        push(m[3], "plain");
        i = m[0].length;
        continue;
      }
    }

    // Numbers
    if (/\d/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(prevChar))) {
      const m = /^(?:0x[0-9a-fA-F_]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/.exec(line.slice(i));
      if (m) {
        push(m[0], "number");
        i += m[0].length;
        continue;
      }
    }

    // Identifiers / keywords / types / function calls
    if (/[A-Za-z_$]/.test(ch)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(line.slice(i));
      if (m) {
        const word = m[0];
        const afterIdx = i + word.length;
        const kwSet =
          lang !== "json" && lang !== "css" && lang !== "html" && lang !== "yaml"
            ? KEYWORDS[lang]
            : null;
        if (kwSet?.has(word)) {
          push(word, "keyword");
        } else if (lang === "json" && (word === "true" || word === "false" || word === "null")) {
          push(word, "keyword");
        } else if (line[afterIdx] === "(") {
          push(word, "function");
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
          push(word, "type");
        } else if (lang === "css" && line.slice(afterIdx).trimStart().startsWith(":")) {
          push(word, "property");
        } else {
          push(word, "plain");
        }
        i = afterIdx;
        continue;
      }
    }

    push(ch, "plain");
    i += 1;
  }

  return tokens;
}

/**
 * Composes syntax highlighting tokens with word-level inline diff highlights cleanly.
 */
export function mergeSyntaxWithInlineDiff(
  line: string,
  filename: string,
  inlineSegments?: InlineDiffSegment[],
): StyledDiffSpan[] {
  const syntaxTokens = tokenizeCodeLine(line, filename);
  if (!inlineSegments || inlineSegments.length === 0) {
    return syntaxTokens.map((t) => ({ text: t.text, kind: t.kind, changed: false }));
  }

  const changedFlags: boolean[] = [];
  for (const seg of inlineSegments) {
    for (let k = 0; k < seg.text.length; k += 1) {
      changedFlags.push(seg.changed);
    }
  }

  const out: StyledDiffSpan[] = [];
  let cursor = 0;
  for (const tok of syntaxTokens) {
    let runStart = 0;
    let runChanged = changedFlags[cursor] ?? false;
    for (let k = 0; k < tok.text.length; k += 1) {
      const cFlag = changedFlags[cursor + k] ?? false;
      if (cFlag !== runChanged) {
        const piece = tok.text.slice(runStart, k);
        if (piece) out.push({ text: piece, kind: tok.kind, changed: runChanged });
        runStart = k;
        runChanged = cFlag;
      }
    }
    const tail = tok.text.slice(runStart);
    if (tail) out.push({ text: tail, kind: tok.kind, changed: runChanged });
    cursor += tok.text.length;
  }

  return out;
}

export function syntaxTokenClass(kind: SyntaxTokenKind): string {
  switch (kind) {
    case "keyword":
      return "text-purple-700 dark:text-purple-400 font-medium";
    case "string":
      return "text-emerald-700 dark:text-emerald-300";
    case "comment":
      return "text-zinc-500 dark:text-zinc-500 italic";
    case "number":
      return "text-amber-700 dark:text-amber-300";
    case "type":
      return "text-sky-700 dark:text-sky-300";
    case "function":
      return "text-blue-700 dark:text-blue-300";
    case "property":
      return "text-cyan-700 dark:text-cyan-300";
    case "tag":
      return "text-rose-700 dark:text-rose-400";
    default:
      return "";
  }
}
