import type { On } from "claude-code";
import { expect, test } from "claude-code/testing";

/** Nothing sits beneath the mod in a test: these hooks stand for the engine. */
function engine(on: On): void {
  on("session.root", () => ({ value: "C:\\proj" }));
  on("session.cwd", () => ({ value: "C:\\proj" }));
  on("tool.call", () => ({ result: {} }));
}

test("Bash: rm -rf is refused before it runs", async ($, on) => {
  engine(on);
  const ran = await $.tool.call({ tool: "Bash", command: "rm -rf build" });
  expect(ran.deny).toContain("рекурсивное удаление запрещено");
});

test("PowerShell: a force push is refused", async ($, on) => {
  engine(on);
  const ran = await $.tool.call({
    tool: "PowerShell",
    command: "git push --force origin main",
  });
  expect(ran.deny).toContain("push с перезаписью истории");
});

test("Monitor: a command for a shell not known here is read both ways", async ($, on) => {
  engine(on);
  const ran = await $.tool.call({
    tool: "Monitor",
    command: "Remove-Item ..\\x.txt",
    description: "watch",
    timeout_ms: 1000,
  });
  expect(ran.deny).toContain("вне папки проекта");
});

test("a safe command reaches the tool", async ($, on) => {
  engine(on);
  const ran = await $.tool.call({
    tool: "Bash",
    command: "ls -la && rm -f build/tmp.txt",
  });
  expect(ran.deny).toBeUndefined();
});

test("a tool without a command is not checked", async ($, on) => {
  engine(on);
  const ran = await $.tool.call({ tool: "Read", file_path: "C:\\proj\\a.txt" });
  expect(ran.deny).toBeUndefined();
});

test("a check that fails refuses the command", async ($, on) => {
  on("session.root", () => ({ deny: "no root here" }));
  on("session.cwd", () => ({ value: "C:\\proj" }));
  on("tool.call", () => ({ result: {} }));
  const ran = await $.tool.call({ tool: "Bash", command: "ls" });
  expect(ran.deny).toContain("проверка команды упала");
});
