#!/bin/sh
set -e
# Запускается от root только чтобы поправить владельца папок,
# затем передаёт управление пользователю puls.
if [ "$(id -u)" = "0" ]; then
  mkdir -p /home/puls /workspace
  chown "${PUID}:${PGID}" /home/puls /workspace
  exec setpriv --reuid="${PUID}" --regid="${PGID}" --init-groups "$0" "$@"
fi

# При первом запуске кладём в рабочую папку «характер» Пульса.
# Если файл уже есть, не трогаем: его можно править под себя.
if [ ! -f /workspace/CLAUDE.md ]; then
  cp /opt/puls/template/CLAUDE.md /workspace/CLAUDE.md
fi
mkdir -p /workspace/memory
exec "$@"
