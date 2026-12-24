# AVISO: arquivo morto. Este servidor 1.x emitia selo sem login e NAO deve ser usado. O painel 2.0 e servido pela propria API.
import http.server
import os
import sys
import urllib.request
import urllib.error
from pathlib import Path

PORT = int(os.environ.get("PORT", 8085))
BACKEND_API_BASE = os.environ.get("GUARDIAN_API_URL", "http://127.0.0.1:5080")
GUARDIAN_API_KEY = os.environ.get("STK_GUARDIAN_API_KEY", "stk-guardian-dev-key")

class GuardianDashboardHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        print(f"[{self.log_date_time_string()}] {format % args}")
    
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        super().end_headers()

    def do_OPTIONS(self):
        if self.path.startswith('/api/'):
            self.send_response(204)
            self.end_headers()
            return
        super().do_OPTIONS()

    def do_GET(self):
        if self.path.startswith('/api/'):
            self._proxy_request('GET')
            return
        super().do_GET()

    def do_POST(self):
        if self.path.startswith('/api/'):
            self._proxy_request('POST')
            return
        super().do_POST()

    def _proxy_request(self, method):
        target_url = f"{BACKEND_API_BASE.rstrip('/')}{self.path}"
        
        try:
            body = None
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length > 0:
                body = self.rfile.read(content_length)

            req = urllib.request.Request(target_url, data=body, method=method)

            # Copy relevant headers
            headers_to_copy = ['accept', 'content-type', 'user-agent']
            for key, val in self.headers.items():
                if key.lower() in headers_to_copy:
                    req.add_header(key, val)

            # Inject Backend Authentication Keys server-side
            req.add_header('X-Api-Key', GUARDIAN_API_KEY)
            req.add_header('X-STK-API-Key', GUARDIAN_API_KEY)

            with urllib.request.urlopen(req) as resp:
                self.send_response(resp.status)
                self.send_header('Content-Type', resp.headers.get('Content-Type', 'application/json'))
                response_data = resp.read()
                self.send_header('Content-Length', str(len(response_data)))
                self.end_headers()
                self.wfile.write(response_data)

        except urllib.error.HTTPError as e:
            self.send_response(e.code)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(e.read())
        except Exception as e:
            print(f"[Proxy Error] {e}")
            self.send_response(502)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            err_msg = f'{{"error": "BFF Proxy Error: {str(e)}"}}'
            self.wfile.write(err_msg.encode('utf-8'))

def main():
    app_dir = Path(__file__).parent
    os.chdir(app_dir)
    
    try:
        with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), GuardianDashboardHandler) as httpd:
            print(f"\n╔════════════════════════════════════════════════════════════╗")
            print(f"║     🛡️ SYSTEKNA VPS GUARDIAN - OPERATIONS DASHBOARD        ║")
            print(f"║        Servidor Web & Proxy BFF (Auth Server-Side)         ║")
            print(f"╚════════════════════════════════════════════════════════════╝")
            print(f"\n🌐 Dashboard rodando em: http://localhost:{PORT}")
            print(f"🔌 Reverse Proxy BFF -> {BACKEND_API_BASE} (Autenticação Ativa)\n")
            
            httpd.serve_forever()
    except KeyboardInterrupt:
        print(f"\n✋ Servidor do Dashboard encerrado pelo usuário")
        sys.exit(0)
    except OSError as e:
        print(f"\n❌ Erro: Porta {PORT} já está em uso")
        sys.exit(1)

if __name__ == '__main__':
    main()
