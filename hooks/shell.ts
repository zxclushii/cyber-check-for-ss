/**
 * Reads a command line the way its shell will split it, without running
 * anything: quotes and escapes resolved, separators and redirections taken
 * out, the commands inside substitutions listed beside the outer ones.
 *
 * A part only the running shell knows (a variable, a substitution, `~`, a
 * brace expansion) marks its word dynamic, so a rule can refuse what it
 * cannot see instead of guessing.
 */

export type Dialect = "bash" | "powershell" | "cmd";

export type Word = {
  /** The word as the command receives it; a dynamic part keeps its source text. */
  text: string;
  /** Part of the word is known only once the shell runs it. */
  dynamic: boolean;
};

/** Splits `source` into simple commands, each a list of words. */
export function parseCommands(source: string, dialect: Dialect): Word[][] {
  const parser = new Parser(source, dialect, 0);
  parser.run(false);
  return parser.commands;
}

type Heredoc = { delimiter: string; stripTabs: boolean };

class Parser {
  readonly commands: Word[][] = [];
  i: number;
  private words: Word[] = [];
  private text = "";
  private dynamic = false;
  private inWord = false;
  /** The next word is a redirection's file, not an argument. */
  private targetNext = false;
  /** The next word ends a here-document; true when `<<-` strips its tabs. */
  private delimiterNext: boolean | undefined;
  private heredocs: Heredoc[] = [];
  /** An unquoted `{` in the current word: a `}` after it is a brace expansion. */
  private openBrace = false;
  /** Parentheses and braces opened by this parser and not yet closed. */
  private depth = 0;

  constructor(
    private readonly src: string,
    private readonly dialect: Dialect,
    start: number,
  ) {
    this.i = start;
  }

  /** Reads to the end, or, when `nested`, past the `)` closing a substitution. */
  run(nested: boolean): void {
    while (this.i < this.src.length) {
      const closed =
        this.dialect === "bash"
          ? this.bash(nested)
          : this.dialect === "powershell"
            ? this.powerShell(nested)
            : this.cmd(nested);
      if (closed) break;
    }
    this.endCommand();
  }

  private bash(nested: boolean): boolean {
    const c = this.src[this.i] ?? "";
    const next = this.src[this.i + 1] ?? "";
    switch (c) {
      case " ":
      case "\t":
      case "\r":
        this.endWord();
        this.i++;
        return false;
      case "\n":
        this.endCommand();
        this.i++;
        this.skipHeredocs();
        return false;
      case "&":
        if (next === ">") {
          this.endWord();
          this.i++;
          this.redirect();
          return false;
        }
        this.endCommand();
        this.i++;
        return false;
      case ";":
      case "|":
        this.endCommand();
        this.i++;
        return false;
      case "(":
        this.endCommand();
        this.depth++;
        this.i++;
        return false;
      case ")":
        return this.close(c, nested);
      case "<":
      case ">":
        this.redirect();
        return false;
      case "\\":
        // A backslash before a line break continues the line.
        if (next !== "\n") this.add(next || "\\");
        this.i += 2;
        return false;
      case "'":
        this.literal("'");
        return false;
      case '"':
        this.bashDoubleQuoted();
        return false;
      case "$":
        this.bashDollar(false);
        return false;
      case "`":
        this.backtick();
        return false;
      case "#":
        if (!this.inWord) {
          this.skipLine();
          return false;
        }
        break;
      case "~":
        if (!this.inWord) this.dynamic = true;
        break;
      case "{":
        this.openBrace = true;
        break;
      case "}":
        if (this.openBrace) this.dynamic = true;
        break;
    }
    this.add(c);
    this.i++;
    return false;
  }

  private bashDoubleQuoted(): void {
    this.inWord = true;
    this.i++;
    while (this.i < this.src.length) {
      const c = this.src[this.i] ?? "";
      const next = this.src[this.i + 1] ?? "";
      if (c === '"') {
        this.i++;
        return;
      }
      if (c === "\\" && next !== "" && '$`"\\\n'.includes(next)) {
        if (next !== "\n") this.add(next);
        this.i += 2;
      } else if (c === "$") {
        this.bashDollar(true);
      } else if (c === "`") {
        this.backtick();
      } else {
        this.add(c);
        this.i++;
      }
    }
  }

  private bashDollar(quoted: boolean): void {
    const start = this.i;
    const next = this.src[this.i + 1] ?? "";
    if (next === "(") {
      this.i += 2;
      this.substitute(start);
      return;
    }
    if (next === "{") {
      const end = this.src.indexOf("}", this.i + 2);
      this.i = end < 0 ? this.src.length : end + 1;
    } else if (/[A-Za-z_]/.test(next)) {
      this.i += 2;
      while (/\w/.test(this.src[this.i] ?? "")) this.i++;
    } else if (/[0-9@*#?$!-]/.test(next)) {
      this.i += 2;
    } else if (!quoted && next === "'") {
      // $'…' decodes escapes, which this reader does not: the word stays unknown.
      let j = this.i + 2;
      while (j < this.src.length && this.src[j] !== "'") {
        j += this.src[j] === "\\" ? 2 : 1;
      }
      this.i = Math.min(j + 1, this.src.length);
    } else if (!quoted && next === '"') {
      // $"…" is a translated string, read as an ordinary one.
      this.i++;
      this.bashDoubleQuoted();
      return;
    } else {
      this.add("$");
      this.i++;
      return;
    }
    this.add(this.src.slice(start, this.i));
    this.dynamic = true;
  }

  /** Reads `…`, the old spelling of $(…), and parses its commands apart. */
  private backtick(): void {
    const start = this.i;
    let inner = "";
    let j = this.i + 1;
    while (j < this.src.length && this.src[j] !== "`") {
      const c = this.src[j] ?? "";
      const next = this.src[j + 1] ?? "";
      if (c === "\\" && next !== "" && "`$\\".includes(next)) {
        inner += next;
        j += 2;
      } else {
        inner += c;
        j++;
      }
    }
    this.i = Math.min(j + 1, this.src.length);
    this.commands.push(...parseCommands(inner, "bash"));
    this.add(this.src.slice(start, this.i));
    this.dynamic = true;
  }

  private powerShell(nested: boolean): boolean {
    const c = this.src[this.i] ?? "";
    const next = this.src[this.i + 1] ?? "";
    switch (c) {
      case " ":
      case "\t":
      case "\r":
      case ",":
        this.endWord();
        this.i++;
        return false;
      case "\n":
      case ";":
      case "|":
      case "&":
        this.endCommand();
        this.i++;
        return false;
      case "(":
      case "{":
        this.endCommand();
        this.depth++;
        this.i++;
        return false;
      case ")":
      case "}":
        return this.close(c, nested);
      case "<":
        if (next === "#") {
          this.skipPast("#>");
          return false;
        }
        this.redirect();
        return false;
      case ">":
        this.redirect();
        return false;
      case "#":
        if (!this.inWord) {
          this.skipLine();
          return false;
        }
        break;
      case "`":
        // An escape; before a line break it continues the line.
        this.i += 2;
        if (next === "\r" && this.src[this.i] === "\n") this.i++;
        else if (next !== "\n") this.add(next);
        return false;
      case "'":
        this.powerShellSingleQuoted();
        return false;
      case '"':
        this.powerShellDoubleQuoted();
        return false;
      case "@":
        if ((next === "'" || next === '"') && this.hereString(next))
          return false;
        if (next === "(" || next === "{") {
          this.endCommand();
          this.i++;
          return false;
        }
        if (/[A-Za-z_]/.test(next)) {
          // @name splats a table of parameters whose values are unknown here.
          const start = this.i;
          this.i += 2;
          while (/\w/.test(this.src[this.i] ?? "")) this.i++;
          this.add(this.src.slice(start, this.i));
          this.dynamic = true;
          return false;
        }
        break;
      case "$":
        this.powerShellDollar();
        return false;
    }
    this.add(c);
    this.i++;
    return false;
  }

  private powerShellSingleQuoted(): void {
    this.inWord = true;
    this.i++;
    while (this.i < this.src.length) {
      const c = this.src[this.i] ?? "";
      if (c === "'") {
        if (this.src[this.i + 1] !== "'") {
          this.i++;
          return;
        }
        this.i++;
      }
      this.add(c);
      this.i++;
    }
  }

  private powerShellDoubleQuoted(): void {
    this.inWord = true;
    this.i++;
    while (this.i < this.src.length) {
      const c = this.src[this.i] ?? "";
      if (c === '"') {
        if (this.src[this.i + 1] !== '"') {
          this.i++;
          return;
        }
        this.add('"');
        this.i += 2;
      } else if (c === "`") {
        this.add(this.src[this.i + 1] ?? "");
        this.i += 2;
      } else if (c === "$") {
        this.powerShellDollar();
      } else {
        this.add(c);
        this.i++;
      }
    }
  }

  private powerShellDollar(): void {
    const start = this.i;
    const next = this.src[this.i + 1] ?? "";
    if (next === "(") {
      this.i += 2;
      this.substitute(start);
      return;
    }
    if (next === "{") {
      const end = this.src.indexOf("}", this.i + 2);
      this.i = end < 0 ? this.src.length : end + 1;
    } else if (/[\w?^$]/.test(next)) {
      // $name, $env:NAME, $script:name, $_, $?, $^, $$
      this.i += 2;
      while (/[\w:]/.test(this.src[this.i] ?? "")) this.i++;
    } else {
      this.add("$");
      this.i++;
      return;
    }
    this.add(this.src.slice(start, this.i));
    this.dynamic = true;
  }

  /** Reads @'…'@ or @"…"@ when the line holds nothing after its opening. */
  private hereString(quote: string): boolean {
    const lineEnd = this.src.indexOf("\n", this.i + 2);
    if (lineEnd < 0 || this.src.slice(this.i + 2, lineEnd).trim() !== "")
      return false;
    const close = this.src.indexOf(`\n${quote}@`, lineEnd);
    this.add(this.src.slice(lineEnd + 1, close < 0 ? this.src.length : close));
    this.i = close < 0 ? this.src.length : close + 3;
    return true;
  }

  private cmd(nested: boolean): boolean {
    const c = this.src[this.i] ?? "";
    switch (c) {
      case " ":
      case "\t":
      case "\r":
        this.endWord();
        this.i++;
        return false;
      case "\n":
      case "&":
      case "|":
        this.endCommand();
        this.i++;
        return false;
      case "(":
        this.endCommand();
        this.depth++;
        this.i++;
        return false;
      case ")":
        return this.close(c, nested);
      case "<":
      case ">":
        this.redirect();
        return false;
      case "^":
        this.add(this.src[this.i + 1] ?? "");
        this.i += 2;
        return false;
      case '"':
        this.literal('"');
        return false;
      case "%": {
        // %NAME%, %1, %~dp0, %*
        const variable = /^%(?:~[a-z]*\d|\d|\*|[^%\s]+%)/i.exec(
          this.src.slice(this.i),
        );
        if (variable) {
          this.add(variable[0]);
          this.dynamic = true;
          this.i += variable[0].length;
          return false;
        }
        break;
      }
    }
    this.add(c);
    this.i++;
    return false;
  }

  /** At `<` or `>`: drops the stream number before it and the file after it. */
  private redirect(): void {
    if (this.inWord && !this.dynamic && /^(\d+|\*)$/.test(this.text))
      this.resetWord();
    else this.endWord();
    const c = this.src[this.i];
    const next = this.src[this.i + 1];
    if (this.dialect === "bash") {
      if (next === "(") {
        // <(…) and >(…): a command whose output stands in for a file.
        const start = this.i;
        this.i += 2;
        this.substitute(start);
        return;
      }
      if (c === "<" && next === "<") {
        if (this.src[this.i + 2] === "<") {
          // <<< word: the word is data.
          this.i += 3;
          this.targetNext = true;
          return;
        }
        const stripTabs = this.src[this.i + 2] === "-";
        this.i += stripTabs ? 3 : 2;
        this.delimiterNext = stripTabs;
        return;
      }
    }
    this.i++;
    const after = this.src[this.i];
    if (
      after === ">" ||
      (this.dialect === "bash" &&
        (after === "|" || after === "&" || after === "<"))
    ) {
      this.i++;
    }
    if (
      this.dialect !== "bash" &&
      this.src[this.i] === "&" &&
      /\d/.test(this.src[this.i + 1] ?? "")
    ) {
      // 2>&1 names a stream, not a file.
      this.i += 2;
      return;
    }
    this.targetNext = true;
  }

  /** Reads $(…) or <(…) from just inside its `(`: its commands join this list. */
  private substitute(start: number): void {
    const inner = new Parser(this.src, this.dialect, this.i);
    inner.run(true);
    this.commands.push(...inner.commands);
    this.i = inner.i;
    this.add(this.src.slice(start, this.i));
    this.dynamic = true;
  }

  /** At a closing `)` or `}`: true when it closes the substitution being read. */
  private close(c: string, nested: boolean): boolean {
    this.i++;
    if (this.depth > 0) {
      this.depth--;
      this.endCommand();
      return false;
    }
    if (nested && c === ")") return true;
    this.endCommand();
    return false;
  }

  /** Reads a quoted run with no escapes in it: bash's '…', cmd's "…". */
  private literal(quote: string): void {
    const end = this.src.indexOf(quote, this.i + 1);
    const stop = end < 0 ? this.src.length : end;
    this.add(this.src.slice(this.i + 1, stop));
    this.i = stop + 1;
  }

  /** After a line break: skips the bodies of the here-documents opened on that line. */
  private skipHeredocs(): void {
    for (const { delimiter, stripTabs } of this.heredocs) {
      while (this.i < this.src.length) {
        const end = this.src.indexOf("\n", this.i);
        const line = this.src
          .slice(this.i, end < 0 ? this.src.length : end)
          .replace(/\r$/, "");
        this.i = end < 0 ? this.src.length : end + 1;
        if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
      }
    }
    this.heredocs = [];
  }

  private skipLine(): void {
    const end = this.src.indexOf("\n", this.i);
    this.i = end < 0 ? this.src.length : end;
  }

  private skipPast(marker: string): void {
    const end = this.src.indexOf(marker, this.i);
    this.i = end < 0 ? this.src.length : end + marker.length;
  }

  private add(text: string): void {
    this.text += text;
    this.inWord = true;
  }

  private endWord(): void {
    if (!this.inWord) return;
    const word: Word = {
      text: this.text,
      // PowerShell's file system reads a leading ~ as the home folder, quoted or not.
      dynamic:
        this.dynamic ||
        (this.dialect === "powershell" && this.text.startsWith("~")),
    };
    if (this.delimiterNext !== undefined) {
      this.heredocs.push({
        delimiter: word.text,
        stripTabs: this.delimiterNext,
      });
      this.delimiterNext = undefined;
    } else if (this.targetNext) {
      this.targetNext = false;
    } else {
      this.words.push(word);
    }
    this.resetWord();
  }

  private resetWord(): void {
    this.text = "";
    this.dynamic = false;
    this.inWord = false;
    this.openBrace = false;
  }

  private endCommand(): void {
    this.endWord();
    this.targetNext = false;
    this.delimiterNext = undefined;
    if (this.words.length > 0) this.commands.push(this.words);
    this.words = [];
  }
}
