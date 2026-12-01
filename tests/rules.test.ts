import { describe, expect, test } from "claude-code/testing";
import { analyze, type Context, type Rule } from "../hooks/rules";
import type { Dialect } from "../hooks/shell";

type Case = readonly [command: string, expected: Rule | undefined];

const WINDOWS: Context = { root: "C:\\proj", cwd: "C:\\proj" };
const POSIX: Context = { root: "/home/u/proj", cwd: "/home/u/proj" };

const BASH: readonly Case[] = [
  ["rm -rf build", "recursive-delete"],
  ["rm -fr build", "recursive-delete"],
  ["rm -r -f build", "recursive-delete"],
  ["rm --recursive build", "recursive-delete"],
  ["sudo rm -rf /", "recursive-delete"],
  ["X=1 rm -Rf dist", "recursive-delete"],
  ["echo ok && rm -rf dist", "recursive-delete"],
  ["if true; then rm -rf dist; fi", "recursive-delete"],
  ['find . -name "*.pyc" -delete', "recursive-delete"],
  ["find . -type f -exec rm {} +", "recursive-delete"],
  ["ls | xargs rm -rf", "recursive-delete"],
  ['bash -c "rm -rf build"', "recursive-delete"],
  ["echo $(rm -rf build)", "recursive-delete"],
  ["echo `rm -rf build`", "recursive-delete"],
  ['cmd //c "rd /s /q build"', "recursive-delete"],
  ["wsl rm -rf /mnt/c/proj/build", "recursive-delete"],
  ["git push --force", "force-push"],
  ["git push -f origin main", "force-push"],
  ["git push -fu origin main", "force-push"],
  ["git push --force-with-lease", "force-push"],
  ["git push origin +main", "force-push"],
  ["git push --mirror backup", "force-push"],
  ["git -C repo push --force", "force-push"],
  ["timeout 60 git push -f", "force-push"],
  ["git push origin main", undefined],
  ["git push -u origin feature/fix-1", undefined],
  ["git push -o ci.skip origin main", undefined],
  ['git commit -m "rm -rf and git push --force"', undefined],
  ['grep -n "rm -rf" README.md', undefined],
  ['echo "rm -rf /"', undefined],
  ["ls # rm -rf /", undefined],
  ["cat <<'EOF' > notes.md\nrm -rf /\nEOF\nls", undefined],
  ["rm notes.txt", undefined],
  ["rm -f src/old.rs", undefined],
  ["rm -f ./a/../b.txt", undefined],
  ["rm -f *.log", undefined],
  ["rm -f /c/proj/tmp.txt", undefined],
  ["rm -f C:/proj/tmp.txt", undefined],
  ['rm -f "C:\\proj\\tmp.txt"', undefined],
  ["cd sub && rm -f x", undefined],
  ["rm -f '~/x'", undefined],
  ["rm -f /etc/hosts", "outside-delete"],
  ["rm -f ../other.txt", "outside-delete"],
  ["rm -f a/../../b.txt", "outside-delete"],
  ["rm -f ../*.log", "outside-delete"],
  ["rm -f /c/other/x.txt", "outside-delete"],
  ["rm -f C:/projects/x", "outside-delete"],
  ["rmdir /c/proj", "outside-delete"],
  ["unlink /tmp/x", "outside-delete"],
  ["cd .. && rm -f x", "outside-delete"],
  ['rm -f "$TMPFILE"', "unverifiable-delete"],
  ["rm -f ~/notes.txt", "unverifiable-delete"],
  ["rm -f src/{a,b}.o", "unverifiable-delete"],
  ['cd "$DIR" && rm -f x', "unverifiable-delete"],
  ["ls | xargs rm", "unverifiable-delete"],
];

const POWERSHELL: readonly Case[] = [
  ["Remove-Item -Recurse -Force build", "recursive-delete"],
  ["Remove-Item build -r", "recursive-delete"],
  ["rm -r build", "recursive-delete"],
  ["rm -rf build", "recursive-delete"],
  ["rd /s /q build", "recursive-delete"],
  ["ri build -Recurse:$true", "recursive-delete"],
  ["Get-ChildItem | Remove-Item -Recurse", "recursive-delete"],
  ['pwsh -NoProfile -Command "Remove-Item -Recurse x"', "recursive-delete"],
  ['cmd /c "del /s /q *.tmp"', "recursive-delete"],
  ["git push --force", "force-push"],
  ["git push origin main", undefined],
  ["Write-Output 'rm -rf /'", undefined],
  ["# Remove-Item -Recurse C:\\", undefined],
  ["$text = @'\nRemove-Item -Recurse C:\\\n'@\n$text", undefined],
  ["Remove-Item -Recurse:$false build", undefined],
  ["Remove-Item x -ErrorAction SilentlyContinue", undefined],
  ["Remove-Item -LiteralPath C:\\proj\\a.txt", undefined],
  ["del .\\old.log", undefined],
  ["Remove-Item C:\\Windows\\Temp\\x.txt", "outside-delete"],
  ["Remove-Item -Path ..\\x.txt", "outside-delete"],
  ["Remove-Item a.txt, ..\\b.txt", "outside-delete"],
  ["Remove-Item HKCU:\\Software\\Foo", "outside-delete"],
  ["Set-Location ..; Remove-Item x", "outside-delete"],
  ["$null = Remove-Item ..\\x", "outside-delete"],
  ["Remove-Item $env:TEMP\\x", "unverifiable-delete"],
  ["Remove-Item ~\\x", "unverifiable-delete"],
  ['Remove-Item "$(Get-Location)\\x"', "unverifiable-delete"],
  ["Get-ChildItem *.tmp | Remove-Item", "unverifiable-delete"],
];

const POSIX_ROOT: readonly Case[] = [
  ["rm -f a.txt", undefined],
  ["rm -f /home/u/proj/a.txt", undefined],
  ["rm -f /home/u/other.txt", "outside-delete"],
  ["rm -f /home/u/proj", "outside-delete"],
  ["rm -f /home/u/projects/x", "outside-delete"],
];

function cases(
  title: string,
  dialect: Dialect,
  context: Context,
  list: readonly Case[],
): void {
  describe(title, () => {
    for (const [command, expected] of list) {
      test(JSON.stringify(command), () => {
        expect(analyze(command, dialect, context)?.rule).toBe(expected);
      });
    }
  });
}

cases("bash, Windows project", "bash", WINDOWS, BASH);
cases("PowerShell, Windows project", "powershell", WINDOWS, POWERSHELL);
cases("bash, Linux project", "bash", POSIX, POSIX_ROOT);

test("a finding names the command and the target it refused", () => {
  expect(analyze("rm -f ../x.txt", "bash", WINDOWS)).toEqual({
    rule: "outside-delete",
    command: "rm -f ../x.txt",
    target: "../x.txt",
  });
});
