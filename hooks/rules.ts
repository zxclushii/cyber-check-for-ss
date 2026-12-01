import { isInside, isWindowsPath, toPlace } from "./paths";
import { parseCommands, type Dialect, type Word } from "./shell";

export type Rule =
  "recursive-delete" | "force-push" | "outside-delete" | "unverifiable-delete";

export type Finding = {
  rule: Rule;
  /** The offending command, rebuilt from its words. */
  command: string;
  /** The deletion target behind an outside or unverifiable finding. */
  target?: string;
};

export type Context = {
  /** The project root, absolute, as the session reports it. */
  root: string;
  /** The folder the command line starts in, absolute. */
  cwd: string;
};

type Scope = {
  dialect: Dialect;
  /** Paths compare the Windows way: drive letters, either slash, any case. */
  windows: boolean;
  root: string | undefined;
  /** Where relative paths start; undefined after a `cd` to a place unknown here. */
  cwd: string | undefined;
};

const POSIX_DELETERS = new Set(["rm", "unlink", "rmdir", "shred"]);
/** Remove-Item and its aliases. */
const REMOVE_ITEM = new Set([
  "remove-item",
  "ri",
  "rm",
  "rmdir",
  "del",
  "erase",
  "rd",
]);
const CMD_DELETERS = new Set(["rd", "rmdir", "del", "erase"]);
const CHANGE_DIRECTORY = new Set([
  "cd",
  "cd..",
  "chdir",
  "pushd",
  "popd",
  "sl",
  "set-location",
  "push-location",
  "pop-location",
]);
/** Commands that run another command written after their own options. */
const WRAPPERS = new Set([
  "sudo",
  "doas",
  "env",
  "command",
  "builtin",
  "exec",
  "nohup",
  "time",
  "nice",
  "ionice",
  "timeout",
  "stdbuf",
  "xargs",
  "watch",
  "busybox",
  "call",
  "start",
  "wsl",
]);
/** bash and PowerShell keywords that stand before a command. */
const KEYWORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "elseif",
  "do",
  "while",
  "until",
  "!",
  "{",
]);
const POSIX_SHELLS = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "ash",
  "mksh",
  "fish",
]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const EVALUATORS = new Set(["eval", "iex", "invoke-expression"]);
/** Remove-Item's parameters that take the next word as their value. */
const REMOVE_ITEM_VALUES = [
  "filter",
  "include",
  "exclude",
  "credential",
  "stream",
  "erroraction",
  "warningaction",
  "informationaction",
  "errorvariable",
  "warningvariable",
  "informationvariable",
  "outvariable",
  "outbuffer",
  "pipelinevariable",
  "progressaction",
];
const REMOVE_ITEM_VALUE_ALIASES = new Set([
  "ea",
  "wa",
  "infa",
  "ev",
  "wv",
  "iv",
  "ov",
  "ob",
  "pv",
  "proga",
]);
/** git's own options that take the next word, before the subcommand. */
const GIT_VALUE_OPTIONS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--super-prefix",
]);
/** git push options that take the next word. */
const PUSH_VALUE_OPTIONS = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

/** Checks a command line against the rules; the first rule it breaks, or undefined. */
export function analyze(
  source: string,
  dialect: Dialect,
  context: Context,
): Finding | undefined {
  const windows = isWindowsPath(context.root);
  return checkSource(source, {
    dialect,
    windows,
    root: toPlace(context.root, undefined, windows),
    cwd: toPlace(context.cwd, undefined, windows),
  });
}

function checkSource(source: string, scope: Scope): Finding | undefined {
  for (const words of parseCommands(source, scope.dialect)) {
    const finding = checkCommand(words, scope);
    if (finding) return finding;
  }
  return undefined;
}

function checkCommand(
  words: readonly Word[],
  scope: Scope,
): Finding | undefined {
  const start = commandStart(words, scope.dialect);
  const head = words[start];
  // Nothing runs, or what runs is only known at run time.
  if (head === undefined || head.dynamic) return undefined;
  const name = commandName(head.text);
  const args = words.slice(start + 1);
  const command = words
    .slice(start)
    .map((word) => word.text)
    .join(" ");

  if (name === "git") return checkGit(args, command);
  if (CHANGE_DIRECTORY.has(name)) {
    scope.cwd = changeDirectory(name, args, scope);
    return undefined;
  }
  if (WRAPPERS.has(name) || (scope.dialect === "cmd" && name === "if")) {
    return checkWrapped(name, args, scope);
  }
  const nested = nestedSource(name, args, scope.dialect);
  if (nested)
    return checkSource(nested.source, { ...scope, dialect: nested.dialect });
  return checkDelete(name, args, scope, command);
}

/** Skips the keywords and assignments in front of the command itself. */
function commandStart(words: readonly Word[], dialect: Dialect): number {
  let k = 0;
  for (;;) {
    const word = words[k];
    if (word === undefined) return k;
    if (
      dialect !== "cmd" &&
      !word.dynamic &&
      KEYWORDS.has(word.text.toLowerCase())
    ) {
      k++;
    } else if (dialect === "bash" && /^[A-Za-z_]\w*\+?=/.test(word.text)) {
      // NAME=value before a command only sets its environment.
      k++;
    } else if (
      dialect === "powershell" &&
      word.dynamic &&
      /^[-+*/%?]?\??=$/.test(words[k + 1]?.text ?? "")
    ) {
      // $x = command
      k += 2;
    } else {
      return k;
    }
  }
}

/** `C:\Git\usr\bin\RM.exe` and `@rd` are rm and rd. */
function commandName(text: string): string {
  const base = text.replace(/^@/, "").split(/[\\/]/).pop() ?? "";
  return base.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "");
}

function checkWrapped(
  name: string,
  args: readonly Word[],
  scope: Scope,
): Finding | undefined {
  // wsl hands its command to Linux, where rm is rm whichever shell called wsl.
  const inner: Scope = name === "wsl" ? { ...scope, dialect: "bash" } : scope;
  const index = args.findIndex(
    (word) => !word.dynamic && isKnown(commandName(word.text), inner.dialect),
  );
  return index < 0 ? undefined : checkCommand(args.slice(index), inner);
}

function isKnown(name: string, dialect: Dialect): boolean {
  return (
    name === "git" ||
    name === "cmd" ||
    (dialect === "bash" && name === "find") ||
    WRAPPERS.has(name) ||
    POSIX_SHELLS.has(name) ||
    POWERSHELLS.has(name) ||
    EVALUATORS.has(name) ||
    deletersOf(dialect).has(name)
  );
}

function deletersOf(dialect: Dialect): ReadonlySet<string> {
  if (dialect === "bash") return POSIX_DELETERS;
  return dialect === "powershell" ? REMOVE_ITEM : CMD_DELETERS;
}

/** The command line another shell is handed: bash -c, pwsh -Command, cmd /c, eval. */
function nestedSource(
  name: string,
  args: readonly Word[],
  dialect: Dialect,
): { source: string; dialect: Dialect } | undefined {
  const rest = (from: number): string =>
    args
      .slice(from)
      .map((word) => word.text)
      .join(" ");
  if (POSIX_SHELLS.has(name)) {
    // -c, also inside a cluster such as -lc: the next word is the script.
    const flag = args.findIndex((word) =>
      /^-[A-Za-z]*c[A-Za-z]*$/.test(word.text),
    );
    const script = flag < 0 ? undefined : args[flag + 1];
    return script && { source: script.text, dialect: "bash" };
  }
  if (POWERSHELLS.has(name)) {
    const flag = args.findIndex((word) =>
      /^[-/]c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i.test(word.text),
    );
    return flag < 0
      ? undefined
      : { source: rest(flag + 1), dialect: "powershell" };
  }
  if (name === "cmd") {
    // Git Bash users write //c, since a lone /c turns into a path there.
    const flag = args.findIndex((word) => /^\/\/?[ck]$/i.test(word.text));
    return flag < 0 ? undefined : { source: rest(flag + 1), dialect: "cmd" };
  }
  if (name === "eval" && dialect === "bash")
    return { source: rest(0), dialect: "bash" };
  if (
    (name === "iex" || name === "invoke-expression") &&
    dialect === "powershell"
  ) {
    return {
      source: rest(/^-c/i.test(args[0]?.text ?? "") ? 1 : 0),
      dialect: "powershell",
    };
  }
  return undefined;
}

function checkDelete(
  name: string,
  args: readonly Word[],
  scope: Scope,
  command: string,
): Finding | undefined {
  if (scope.dialect === "bash") {
    if (name === "find") return checkFind(args, scope, command);
    return POSIX_DELETERS.has(name)
      ? checkPosixDelete(name, args, scope, command)
      : undefined;
  }
  if (scope.dialect === "powershell") {
    return REMOVE_ITEM.has(name)
      ? checkRemoveItem(args, scope, command)
      : undefined;
  }
  return CMD_DELETERS.has(name)
    ? checkCmdDelete(args, scope, command)
    : undefined;
}

function checkPosixDelete(
  name: string,
  args: readonly Word[],
  scope: Scope,
  command: string,
): Finding | undefined {
  let recursive = false;
  let options = true;
  const targets: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === undefined) continue;
    const { text } = word;
    if (options && !word.dynamic && text.length > 1 && text.startsWith("-")) {
      if (text === "--") options = false;
      else if (
        name === "rm" &&
        (text === "--recursive" || /^-[^-]*[rR]/.test(text))
      )
        recursive = true;
      // shred's -n and -s take a number in the next word.
      else if (name === "shred" && /^-[^-]*[ns]$/.test(text)) i++;
      continue;
    }
    targets.push(word);
  }
  if (recursive) return { rule: "recursive-delete", command };
  return checkTargets(targets, scope, command);
}

/** find deletes all it matches below its start points, so -delete counts as recursive. */
function checkFind(
  args: readonly Word[],
  scope: Scope,
  command: string,
): Finding | undefined {
  let deletes = false;
  for (let i = 0; i < args.length; i++) {
    const text = args[i]?.text;
    if (text === "-delete") deletes = true;
    if (
      text !== "-exec" &&
      text !== "-execdir" &&
      text !== "-ok" &&
      text !== "-okdir"
    )
      continue;
    const end = args.findIndex(
      (word, k) => k > i && (word.text === ";" || word.text === "+"),
    );
    const inner = args.slice(i + 1, end < 0 ? args.length : end);
    const first = inner[0];
    if (
      first !== undefined &&
      !first.dynamic &&
      POSIX_DELETERS.has(commandName(first.text))
    ) {
      deletes = true;
    } else {
      const finding = checkCommand(inner, { ...scope });
      if (finding) return finding;
    }
    i = end < 0 ? args.length : end;
  }
  return deletes ? { rule: "recursive-delete", command } : undefined;
}

function checkRemoveItem(
  args: readonly Word[],
  scope: Scope,
  command: string,
): Finding | undefined {
  let recursive = false;
  const targets: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === undefined) continue;
    const { text } = word;
    if (text.length > 1 && text.startsWith("-")) {
      const colon = text.indexOf(":");
      const parameter = (
        colon < 0 ? text.slice(1) : text.slice(1, colon)
      ).toLowerCase();
      const value = colon < 0 ? undefined : text.slice(colon + 1);
      if (isPrefixOf(parameter, "recurse") || /^[rf]*r[rf]*$/.test(parameter)) {
        // -rf is bash's spelling, kept from habit. -Recurse:$false turns it off.
        if (value === undefined || !/^(\$false|false|0)$/i.test(value))
          recursive = true;
      } else if (isPathParameter(parameter)) {
        const target =
          value === undefined
            ? args[++i]
            : { text: value, dynamic: word.dynamic };
        if (target !== undefined) targets.push(target);
      } else if (value === undefined && isValueParameter(parameter)) {
        i++;
      }
      continue;
    }
    // rd /s is cmd's spelling, kept from habit.
    if (!word.dynamic && /^\/s$/i.test(text)) recursive = true;
    else targets.push(word);
  }
  if (recursive) return { rule: "recursive-delete", command };
  return checkTargets(targets, scope, command);
}

function isPathParameter(parameter: string): boolean {
  return (
    (parameter.length >= 2 && isPrefixOf(parameter, "path")) ||
    isPrefixOf(parameter, "literalpath") ||
    parameter === "pspath" ||
    parameter === "lp"
  );
}

function isValueParameter(parameter: string): boolean {
  return (
    REMOVE_ITEM_VALUE_ALIASES.has(parameter) ||
    (parameter.length >= 2 &&
      REMOVE_ITEM_VALUES.some((name) => isPrefixOf(parameter, name)))
  );
}

function isPrefixOf(prefix: string, name: string): boolean {
  return prefix.length > 0 && name.startsWith(prefix);
}

function checkCmdDelete(
  args: readonly Word[],
  scope: Scope,
  command: string,
): Finding | undefined {
  let recursive = false;
  const targets: Word[] = [];
  for (const word of args) {
    if (!word.dynamic && word.text.startsWith("/")) {
      // Switches may run together: /s/q.
      if (/\/s(?![a-z])/i.test(word.text)) recursive = true;
    } else {
      targets.push(word);
    }
  }
  if (recursive) return { rule: "recursive-delete", command };
  return checkTargets(targets, scope, command);
}

function checkTargets(
  targets: readonly Word[],
  scope: Scope,
  command: string,
): Finding | undefined {
  // Nothing named: the targets come from a pipe or xargs, out of sight.
  if (targets.length === 0) return { rule: "unverifiable-delete", command };
  for (const word of targets) {
    const place = word.dynamic
      ? undefined
      : toPlace(word.text, scope.cwd, scope.windows);
    if (place === undefined || scope.root === undefined) {
      return { rule: "unverifiable-delete", command, target: word.text };
    }
    if (!isInside(place, scope.root))
      return { rule: "outside-delete", command, target: word.text };
  }
  return undefined;
}

/** Where a cd leaves the rest of the line, or undefined when that is unknown here. */
function changeDirectory(
  name: string,
  args: readonly Word[],
  scope: Scope,
): string | undefined {
  if (name === "cd..") return toPlace("..", scope.cwd, scope.windows);
  if (name === "popd" || name === "pop-location") return undefined;
  const target = args.find(
    (word) => word.dynamic || !isOption(word.text, scope.dialect),
  );
  // A bare cd goes to the home folder, except in cmd, where it only prints.
  if (target === undefined)
    return scope.dialect === "cmd" ? scope.cwd : undefined;
  if (target.dynamic || target.text === "-") return undefined;
  return toPlace(target.text, scope.cwd, scope.windows);
}

function isOption(text: string, dialect: Dialect): boolean {
  return dialect === "cmd"
    ? text.startsWith("/")
    : text.length > 1 && text.startsWith("-");
}

function checkGit(args: readonly Word[], command: string): Finding | undefined {
  let i = 0;
  for (;;) {
    const text = args[i]?.text;
    if (text !== undefined && GIT_VALUE_OPTIONS.has(text)) i += 2;
    else if (text?.startsWith("-")) i++;
    else break;
  }
  const subcommand = args[i];
  if (
    subcommand === undefined ||
    subcommand.dynamic ||
    subcommand.text !== "push"
  )
    return undefined;
  return isForcePush(args.slice(i + 1))
    ? { rule: "force-push", command }
    : undefined;
}

function isForcePush(args: readonly Word[]): boolean {
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const text = args[i]?.text ?? "";
    if (options && text.startsWith("-")) {
      if (text === "--") options = false;
      else if (
        text === "--force" ||
        text === "--mirror" ||
        text.startsWith("--force-with-lease")
      )
        return true;
      else if (PUSH_VALUE_OPTIONS.has(text)) i++;
      else if (!text.startsWith("--")) {
        // A cluster of short options: f forces; o takes the rest, or the next word.
        for (let j = 1; j < text.length; j++) {
          if (text[j] === "f") return true;
          if (text[j] === "o") {
            if (j === text.length - 1) i++;
            break;
          }
        }
      }
      continue;
    }
    // +refspec forces that one update.
    if (text.startsWith("+")) return true;
  }
  return false;
}
