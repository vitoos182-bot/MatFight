#!/usr/bin/env python3
"""🥊 Тервербокс — локальный сервер с сохранением AI и логов на диск."""
import http.server
import json
import os
from pathlib import Path

BASE_DIR = Path(__file__).parent
AI_MEMORY = BASE_DIR / 'ai_memory.json'
LOGS_FILE = BASE_DIR / 'logs.json'
PORT = 5002

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path == '/api/ai-memory':
            self._send_json(self._load(AI_MEMORY, {}))
            return
        if self.path == '/api/logs':
            self._send_json(self._load(LOGS_FILE, []))
            return
        super().do_GET()

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length) if length else b'{}'
        try:
            data = json.loads(body) if body else {}
        except json.JSONDecodeError:
            data = {}

        if self.path == '/api/ai-memory':
            self._save(AI_MEMORY, data)
            self._send_json({'ok': True})
            return
        if self.path == '/api/logs':
            self._save(LOGS_FILE, data)
            self._send_json({'ok': True})
            return
        self.send_response(404)
        self.end_headers()

    def _load(self, path, default):
        if path.exists():
            try:
                return json.loads(path.read_text('utf-8'))
            except Exception:
                return default
        return default

    def _save(self, path, data):
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), 'utf-8')

    def _send_json(self, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    os.chdir(BASE_DIR)
    print(f'🥊 Тервербокс')
    print(f'   URL:    http://localhost:{PORT}')
    print(f'   Папка:  {BASE_DIR}')
    print(f'   AI:     {AI_MEMORY}')
    print(f'   Логи:   {LOGS_FILE}')
    print()
    print('Ctrl+C для остановки сервера')
    print('─' * 50)
    with http.server.ThreadingHTTPServer(('', PORT), Handler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\nСервер остановлен.')
