#!/bin/bash
cd "$(dirname "$0")"

echo "🥊 Тервербокс — запуск..."
echo "Папка: $(pwd)"
echo ""

if lsof -Pi :5002 -sTCP:LISTEN -t >/dev/null 2>&1; then
    echo "Сервер уже запущен на порту 5002. Открываю браузер..."
    open "http://localhost:5002"
    exit 0
fi

python3 server.py &
SERVER_PID=$!
sleep 1.5

open "http://localhost:5002"

trap "kill $SERVER_PID 2>/dev/null" EXIT
wait $SERVER_PID
