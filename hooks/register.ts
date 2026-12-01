import type { Register } from "claude-code";
import { analyze, type Finding } from "./rules";
import type { Dialect } from "./shell";

const NAME = "cyber-check";
const ADVICE =
  "Не обходи запрет другой командой: если это правда нужно, попроси пользователя выполнить команду самому.";

export const register: Register = (on) => {
  // Every tool that takes a shell command: Bash, PowerShell, Monitor, a terminal connector.
  on("tool.call", { command: /\S/ }, async ($, e, next) => {
    const command: unknown = "command" in e ? e.command : undefined;
    if (typeof command !== "string") return next(e);
    const [root, cwd] = await Promise.all([$.session.root(), $.session.cwd()]);
    for (const dialect of dialectsOf(String(e.tool))) {
      const finding = analyze(command, dialect, { root, cwd });
      if (finding) return { deny: explain(finding, root) };
    }
    return next(e);
  }).catch(($, e, next) =>
    // A guard that fails would let the command through: refuse it instead.
    next.called
      ? next(e)
      : {
          deny: `${NAME}: проверка команды упала, поэтому команда не запущена. ${ADVICE}`,
        },
  );
};

function dialectsOf(tool: string): readonly Dialect[] {
  if (tool === "Bash") return ["bash"];
  if (tool === "PowerShell") return ["powershell"];
  // Which shell reads the command is not known here, so both readings must pass.
  return ["bash", "powershell"];
}

function explain(finding: Finding, root: string): string {
  const command = `Команда: «${clip(finding.command)}».`;
  switch (finding.rule) {
    case "recursive-delete":
      return `${NAME}: рекурсивное удаление запрещено (rm -rf, Remove-Item -Recurse, rd /s, find -delete). ${command} ${ADVICE}`;
    case "force-push":
      return `${NAME}: push с перезаписью истории запрещён (--force, -f, --force-with-lease, +ветка, --mirror). ${command} Сделай обычный git push. ${ADVICE}`;
    case "outside-delete":
      return `${NAME}: удаление вне папки проекта (${root}) или самой этой папки запрещено. Цель: «${finding.target ?? ""}». ${command} ${ADVICE}`;
    case "unverifiable-delete": {
      const why =
        finding.target === undefined
          ? "что удалять, команда получает из конвейера или xargs"
          : `путь «${finding.target}» станет известен только при запуске (переменная, подстановка, ~ или cd в неизвестную папку)`;
      return `${NAME}: не могу проверить, что удаление остаётся внутри папки проекта (${root}): ${why}. ${command} Перепиши команду с явным путём внутри проекта.`;
    }
  }
}

function clip(text: string): string {
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}
