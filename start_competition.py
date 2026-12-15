"""Single-origin competition service. Local acceptance and TLS deployment use the same app."""
import argparse
import os
from pathlib import Path
import secrets
import sys
from urllib.parse import urlsplit

from model_settings import DEFAULT_BASE_URL, DEFAULT_MODEL, FLASH_BASE_URL, FLASH_MODEL, load_model_config
from model_settings import MINIMAX_BASE_URL, MINIMAX_MODEL
from campus.origins import campus_address, canonical_origin

ROOT = Path(__file__).resolve().parent
LOCAL_DATA = ROOT / "交我心数据" / "members"


def master_key(directory, *, development):
    """Keep the key stable. Never silently re-key existing student data."""
    secret = os.environ.get("JWX_MASTER_KEY", "")
    if not secret and development:
        keyfile = directory / "development.key"
        if not keyfile.exists():
            if (directory / "identity.sqlite3").exists() or (directory / "records.sqlite3").exists():
                raise ValueError("缺少原有的数据库密钥，不能创建替代密钥。")
            with os.fdopen(os.open(keyfile, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as out:
                out.write(secrets.token_hex(32))
        stat = keyfile.stat()
        if keyfile.is_symlink() or (os.name == "posix" and
                                   (stat.st_uid != os.geteuid() or stat.st_mode & 0o077)):
            raise ValueError("请检查本机密钥文件的归属及私有权限。")
        secret = keyfile.read_text(encoding="ascii").strip()
    if len(secret) != 64 or not all(c in "0123456789abcdefABCDEF" for c in secret):
        raise ValueError("需要 32 字节随机主密钥 JWX_MASTER_KEY（64 位十六进制）。")
    return bytes.fromhex(secret)


def configure_model(live, *, development):
    """Pin each provider to its own endpoint and credentials. Preview stays offline."""
    os.environ["JWX_CAMPUS_MODEL"] = "0"
    os.environ["JWX_CAMPUS_AI_GUIDES"] = "0"
    os.environ["JWX_CAMPUS_REVIEW"] = "0"
    if not live:
        os.environ["JWX_PREVIEW_ONLY"] = "1"
        return
    if os.environ.get("JWX_PREVIEW_ONLY") == "1":
        raise ValueError("当前进程限定为离线模式，请使用独立环境。")
    provider = os.environ.get("JWX_MODEL_PROVIDER", "school").strip()
    if provider == "deepseek":
        key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
        if not key or not key.isascii() or any(not 33 <= ord(c) <= 126 for c in key):
            raise ValueError("请为 DeepSeek 官方服务单独配置 DEEPSEEK_API_KEY。")
        config = dict(base_url=FLASH_BASE_URL, model=FLASH_MODEL, key=key)
    elif provider == "minimax":
        key = os.environ.get("MINIMAX_API_KEY", "").strip()
        if not key or not key.isascii() or any(not 33 <= ord(c) <= 126 for c in key):
            raise ValueError("请为 MiniMax 国内官方服务单独配置 MINIMAX_API_KEY。")
        config = dict(base_url=MINIMAX_BASE_URL, model=MINIMAX_MODEL, key=key)
    elif provider == "school":
        if not development and not os.environ.get("LLM_API_KEY", "").strip():
            raise ValueError("云端须通过服务端环境注入 LLM_API_KEY。")
        try:
            config = load_model_config()
        except (OSError, ValueError):
            raise ValueError("请核对服务端模型配置文件与权限。") from None
        if (not config["key"] or config["base_url"] != DEFAULT_BASE_URL
                or os.environ.get("LLM_ALLOWED_BASE_URL", DEFAULT_BASE_URL).rstrip("/") != DEFAULT_BASE_URL
                or config["model"] not in {DEFAULT_MODEL, "deepseek-reasoner", "qwen"}):
            raise ValueError("请使用学校模型地址、有效的调用名及服务端密钥。")
    else:
        raise ValueError("不支持的 JWX_MODEL_PROVIDER。")
    os.environ.update(LLM_ALLOWED_BASE_URL=config["base_url"], LLM_BASE_URL=config["base_url"],
                      LLM_MODEL=config["model"], LLM_API_KEY=config["key"], JWX_CAMPUS_MODEL="1",
                      JWX_CAMPUS_AI_GUIDES="1", JWX_CAMPUS_REVIEW="1")


def check_data_pair(directory):
    files = [directory / name for name in ("identity.sqlite3", "records.sqlite3")]
    if any(path.is_symlink() or (path.exists() and (not path.is_file() or not path.stat().st_size))
           for path in files) or files[0].exists() != files[1].exists():
        raise ValueError("账号库与记录库不完整，请从同一时间点的备份成对恢复。")


def serve(args):
    import uvicorn
    if not 1 <= args.port <= 65535:
        raise ValueError("端口无效。")
    development = not args.origin
    guest_only = getattr(args, "campus_guest", False)
    origin = (args.origin or f"http://127.0.0.1:{args.port}").rstrip("/")
    account_origin = getattr(args, "account_origin", None)
    if account_origin and not guest_only:
        raise ValueError("仅校内游客入口可指定单独的 HTTPS 账号地址。")
    if guest_only:
        origin = canonical_origin(origin, campus_guest=True)
        if (not args.origin or urlsplit(origin).scheme != "http"
                or not campus_address(urlsplit(origin).hostname)
                or (args.bind != "127.0.0.1" and not campus_address(args.bind))
                or args.proxy or args.cert or args.key):
            raise ValueError("校内游客模式须指定内网 HTTP 地址及本机内网监听 IP。")
        if not args.data_dir or not Path(args.data_dir).is_absolute():
            raise ValueError("请为游客试用指定独立持久化目录的绝对路径。")
    elif development:
        if args.cert or args.key or args.proxy or args.bind != "127.0.0.1":
            raise ValueError("开发模式仅监听 127.0.0.1，请指定 HTTPS 公开地址再配置云端。")
    else:
        if urlsplit(origin).scheme != "https":
            raise ValueError("云端独立账号要求可信 HTTPS，不能用明文 HTTP 传输密码。")
        if args.proxy:
            if args.bind != "127.0.0.1" or args.cert or args.key:
                raise ValueError("本机反向代理模式只能监听回环地址，TLS 由代理终止。")
        elif not (args.cert and args.key):
            raise ValueError("请提供 --cert 和 --key，或使用同机 HTTPS 代理 --proxy。")
        if not args.data_dir or not Path(args.data_dir).is_absolute():
            raise ValueError("请通过 JWX_DATA_DIR 指定持久化目录的绝对路径。")

    os.umask(0o077)
    directory = Path(args.data_dir) if args.data_dir else LOCAL_DATA
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.is_symlink() or (os.name == "posix" and (
            directory.stat().st_uid != os.geteuid() or directory.stat().st_mode & 0o077)):
        raise ValueError("持久化目录应由当前服务用户独占且权限为 0700。")
    check_data_pair(directory)
    secret = master_key(directory, development=development)
    configure_model(args.school_model, development=development)
    os.environ["JWX_CAMPUS_DIRECTORY"] = "approved" if args.directory else "off"

    # Import the original model bridge only after resolving private configuration.
    from campus.service import business, member_app
    from campus.store import Store
    import jiaowoxin_workflow as workflow
    origin = canonical_origin(origin, campus_guest=guest_only)
    if args.school_model and (not business.model_enabled() or not workflow.OPENJIUWEN_AVAILABLE
                              or workflow._sdk_import_error is not None):
        raise ValueError("模型或 openJiuwen 未能初始化，请核对本机 Python 依赖和服务端配置。")
    try:
        store = Store(directory, secret, "urn:jwx:members")
    except RuntimeError:
        raise ValueError("数据库与服务端主密钥不匹配，请核对原有密钥及持久化目录。") from None
    app = member_app(origin, store, guest_only=guest_only, account_origin=account_origin)
    mode = "模型已配置，按用户授权调用" if args.school_model else "离线验收"
    access = "校内游客试用" if guest_only else "独立账号与临时体验"
    print(f"交我心 · {origin}/ · {mode} · {access}", flush=True)
    uvicorn.run(app, host=args.bind, port=args.port, proxy_headers=args.proxy,
                forwarded_allow_ips="127.0.0.1", access_log=False, server_header=False,
                log_level="warning", ssl_certfile=args.cert, ssl_keyfile=args.key,
                limit_concurrency=96, timeout_keep_alive=8)


def main():
    parser = argparse.ArgumentParser(description="交我心 · 统一网页版")
    parser.add_argument("--port", type=int, default=8790)
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--origin", default=os.getenv("JWX_ORIGIN"), help="正式应用的 HTTPS 地址（含非标准端口）")
    parser.add_argument("--data-dir", default=os.getenv("JWX_DATA_DIR"))
    parser.add_argument("--school-model", "--live-model", action="store_true", help="允许按单独授权调用配置的模型服务")
    parser.add_argument("--directory", action="store_true", help="启用经确认可展示的校方目录快照，不授权转发给模型")
    parser.add_argument("--campus-guest", action="store_true", help="显式开放内网 IP 的 HTTP 游客试用，不开放账号登录或注册")
    parser.add_argument("--account-origin", help="已验收的独立 HTTPS 账号入口，仅供游客页跳转")
    parser.add_argument("--proxy", action="store_true", help="由同机 HTTPS 反向代理接收请求")
    parser.add_argument("--cert", help="HTTPS 证书链")
    parser.add_argument("--key", help="HTTPS 私钥文件")
    try:
        serve(parser.parse_args())
    except (OSError, ValueError) as error:
        sys.exit(f"启动失败，{error}")


if __name__ == "__main__":
    main()
