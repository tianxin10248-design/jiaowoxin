"""Run an isolated local rehearsal or a configured HTTPS deployment."""
import argparse
import os
from pathlib import Path
import secrets
import tempfile

import uvicorn

def rehearsal(directory, port):
    from campus.service import Settings, create_app
    from campus.store import Store
    from public_app import app as guide
    settings = Settings.local(port)
    state = Store(directory, secrets.token_bytes(32), "urn:jwx:rehearsal", preview=True)
    campus = create_app(settings, state)
    guide_host = f"guide.localhost:{port}".encode()

    async def route(scope, receive, send):
        # Independent ASGI apps, different hostnames and no shared browser credentials.
        hosts = [v for k,v in scope.get("headers", ()) if k == b"host"]
        target = guide if hosts == [guide_host] else campus
        await target(scope, receive, send)
    return route


def main():
    parser = argparse.ArgumentParser(description="交我心校园多人版")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--preview", action="store_true", help="本机虚构身份，关闭模型，退出进程后清除数据")
    mode.add_argument("--school", action="store_true", help="校方 OIDC，必须配置 HTTPS")
    parser.add_argument("--port", type=int, default=8780)
    parser.add_argument("--cert")
    parser.add_argument("--key")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("端口无效")
    options = dict(host="127.0.0.1", port=args.port, access_log=False, proxy_headers=False,
                   log_level="warning", server_header=False)
    if args.preview:
        os.environ["JWX_PREVIEW_ONLY"] = "1"
        with tempfile.TemporaryDirectory(prefix="jwx-rehearsal-") as directory:
            app = rehearsal(Path(directory), args.port)
            print(f"仅本机虚构身份预览，停止服务会清除记录。\n学生 http://localhost:{args.port}/"
                  f"\n后台 http://admin.localhost:{args.port}/", flush=True)
            uvicorn.run(app, **options)
    else:
        if not args.cert or not args.key:
            parser.error("校方模式需要独立 HTTPS 证书和密钥。")
        from campus.service import production
        uvicorn.run(production(), ssl_certfile=args.cert, ssl_keyfile=args.key, **options)


if __name__ == "__main__":
    main()
