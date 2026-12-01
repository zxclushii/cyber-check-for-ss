# cyber-check

Мод для Claude Code. Перехватывает каждую команду, которую Claude запускает через Bash, PowerShell, Monitor или терминальный коннектор, и блокирует её до запуска, если она нарушает одно из правил. Это проверка в коде движка, а не инструкция в промпте: забыть или переубедить её Claude не может.

## Что блокируется

| Правило | Примеры |
| --- | --- |
| Рекурсивное удаление | `rm -rf`, `rm -r`, `Remove-Item -Recurse`, `rd /s`, `del /s`, `find -delete`, `find -exec rm` |
| Push с перезаписью истории | `git push --force`, `-f`, `--force-with-lease`, `+ветка`, `--mirror` |
| Удаление вне папки проекта | `rm ../file`, `rm /etc/hosts`, `Remove-Item C:\Windows\x`, удаление самой папки проекта |
| Удаление, путь которого нельзя проверить | `rm "$FILE"`, `rm ~/x`, `ls \| xargs rm`, `Get-ChildItem \| Remove-Item` |

Команда разбирается так, как её увидит шелл: с кавычками, комментариями, here-doc, `cd` внутри строки, обёртками (`sudo`, `xargs`, `timeout`, `wsl`) и вложенными шеллами (`bash -c`, `pwsh -Command`, `cmd /c`, `$(…)`). Поэтому `git commit -m "rm -rf"` или `grep "rm -rf" file` проходят.

При блокировке Claude получает причину и просьбу не обходить запрет, а попросить пользователя выполнить команду самому. Если сама проверка упадёт, команда тоже блокируется.

## Ограничения

Это страховка от ошибок, а не песочница. Мод читает текст команды и не видит:

- что делает скрипт из файла (`bash script.sh`, `python -c ...`);
- git-алиасы и функции шелла;
- символические ссылки, ведущие из проекта наружу;
- команду, специально спрятанную от проверки (base64, `-EncodedCommand`).

## Установка

В терминальной сессии Claude Code:

```
/plugin install cyber-check --marketplace zxclushii/cyber-check-for-ss
```

На вопрос `Add marketplace?` ответь `y`, затем выбери область установки (user — во всех сессиях).

Из обычного терминала:

```
claude plugin install cyber-check --marketplace zxclushii/cyber-check-for-ss
```

В десктоп-приложении, где `/plugin` не работает: нажми + рядом с полем ввода, затем Plugins, Add marketplace с `zxclushii/cyber-check-for-ss`, затем Add plugin.

## Разработка

Правила — в `hooks/rules.ts`, разбор команд — в `hooks/shell.ts`. Тесты запускаются из папки репозитория:

```
claude plugin test .
```
