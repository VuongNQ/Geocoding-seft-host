"""Private, single-worker HTTP adapter. No address/access logs."""
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from postal_adapter import parse_address

# Fail startup if the model cannot load.
if not parse_address("1 đường mẫu, Việt Nam"):
    raise RuntimeError("Libpostal startup smoke test returned no components")

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(3)

    def send_json(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send_json(200 if self.path == "/health" else 404,
                       {"ready": True} if self.path == "/health" else {"error": "not_found"})

    def do_POST(self):
        if self.path != "/parse":
            return self.send_json(404, {"error": "not_found"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 8192:
                return self.send_json(400, {"error": "invalid_length"})
            data = json.loads(self.rfile.read(length))
            address = data.get("address") if isinstance(data, dict) else None
            if not isinstance(address, str) or not address.strip() or len(address) > 500:
                return self.send_json(400, {"error": "invalid_address"})
        except (ValueError, OSError):
            return self.send_json(400, {"error": "invalid_request"})
        try:
            components = [{"value": value, "label": label}
                          for value, label in parse_address(address)]
        except Exception:
            return self.send_json(503, {"error": "parser_unavailable"})
        self.send_json(200, {"components": components})

HTTPServer(("0.0.0.0", 8081), Handler).serve_forever()
