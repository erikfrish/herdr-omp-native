// A small, language-agnostic highlighter for code and diff lines: comments,
// strings, numbers, keywords, calls and type-like names. Good enough to make
// code readable; not a parser. Pure, so bun can test it.

const KEYWORDS = new Set(`
abstract and as async await break case catch class const continue def default defer del delete do elif else enum
except export extends false final finally fn for from func function go if impl import in interface is let loop match
mod module mut new nil none not null of or package pass private protected pub public raise return self static struct
super switch then this throw true try type typeof undefined union unsafe use var void where while with yield
local end elseif begin rescue unless until module require echo fi esac done
`.trim().split(/\s+/));

const LINE_COMMENT = { "#": ["py", "python", "sh", "bash", "zsh", "fish", "rb", "ruby", "yaml", "yml", "toml", "nix", "make", "dockerfile", "r", "perl", "conf", "ini"], "--": ["sql", "lua", "hs", "haskell"] };
/** Languages with `//` and block comments. */
const SLASH = new Set(["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "javascript", "typescript", "c", "h", "cc", "cpp", "cxx", "hpp", "c++", "go", "rs", "rust", "java", "kt", "kotlin", "swift", "cs", "csharp", "php", "scala", "dart", "css", "scss", "less", "jsonc", "json5", "zig", "proto", "groovy", "gradle"]);

function langOf(lang, path) {
  const l = String(lang ?? "").toLowerCase();
  if (l) return l;
  const m = /\.([a-z0-9]+)$/i.exec(String(path ?? ""));
  return m ? m[1].toLowerCase() : "";
}

/**
 * Tokens of one line: [{ t, k }] with k one of "", "kw", "str", "com", "num", "fn",
 * "type". `state.block` carries an open block comment across lines.
 */
export function highlightLine(line, lang, path, state = {}) {
  const l = langOf(lang, path);
  // An unknown language (or none) gets no comment or string guesses: `https://` is not a
  // comment and the apostrophe in "don't" opens no string.
  const known = SLASH.has(l) || LINE_COMMENT["#"].includes(l) || LINE_COMMENT["--"].includes(l) || l === "json";
  const hash = LINE_COMMENT["#"].includes(l);
  const dash = LINE_COMMENT["--"].includes(l);
  const slash = SLASH.has(l);
  const out = [];
  const push = (t, k) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.k === k) last.t += t;
    else out.push({ t, k });
  };
  let i = 0;
  const s = String(line);
  while (i < s.length) {
    if (state.block) {
      const end = s.indexOf("*/", i);
      if (end < 0) {
        push(s.slice(i), "com");
        return out;
      }
      push(s.slice(i, end + 2), "com");
      i = end + 2;
      state.block = false;
      continue;
    }
    const rest = s.slice(i);
    if (slash && rest.startsWith("/*")) {
      state.block = true;
      continue;
    }
    if ((slash && rest.startsWith("//")) || (hash && rest[0] === "#" && (i === 0 || /\s/.test(s[i - 1]))) || (dash && rest.startsWith("--"))) {
      push(rest, "com");
      return out;
    }
    const q = rest[0];
    if (known && (q === '"' || q === "'" || q === "`")) {
      let j = 1;
      while (j < rest.length && rest[j] !== q) j += rest[j] === "\\" ? 2 : 1;
      push(rest.slice(0, j + 1), "str");
      i += j + 1;
      continue;
    }
    const num = /^(0x[0-9a-f_]+|\d[\d_]*(\.\d+)?(e[+-]?\d+)?)\b/i.exec(rest);
    if (num && (i === 0 || !/[\w$]/.test(s[i - 1]))) {
      push(num[0], "num");
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (word) {
      const w = word[0];
      const after = rest.slice(w.length);
      const k = KEYWORDS.has(w) ? "kw" : /^\s*\(/.test(after) ? "fn" : /^[A-Z][a-z0-9]/.test(w) ? "type" : "";
      push(w, k);
      i += w.length;
      continue;
    }
    push(rest[0], "");
    i += 1;
  }
  return out;
}
