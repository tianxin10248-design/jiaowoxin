"""Local administrative setup on a fresh deployment. Never print secrets."""
from getpass import getpass
import os
from pathlib import Path
import re
import secrets
import sys
from urllib.parse import urlsplit


def initialize(origin, token, destination):
    if not re.fullmatch(r"https://[a-z0-9.-]+(:[0-9]+)?", origin) or urlsplit(origin).port == 0:
        raise ValueError("需要浏览器实际访问的 HTTPS 地址，不带路径。")
    if not re.fullmatch(r"[A-Za-z0-9_.~-]{12,256}", token):
        raise ValueError("请检查学校 API 密钥格式。")
    contents = (f"JWX_ORIGIN={origin}\nJWX_MASTER_KEY={secrets.token_hex(32)}\n"
                f"LLM_API_KEY={token}\nLLM_MODEL=deepseek-chat\n")
    with os.fdopen(os.open(destination, os.O_WRONLY | os.O_EXCL | os.O_CREAT, 0o600), "w") as out:
        out.write(contents)


if __name__ == "__main__":
    if not sys.stdin.isatty():
        sys.exit("请在交互式终端执行。")
    if Path("/var/lib/jiaowoxin/members").exists():
        sys.exit("已存在数据目录，请使用原来的环境文件和主密钥。")
    try:
        initialize(input("公开 HTTPS 地址 > ").strip().rstrip("/"),
                   getpass("学校 API 密钥（不回显）> ").strip(), "/etc/jiaowoxin.env")
    except FileExistsError:
        sys.exit("环境文件已存在，未覆盖。升级请沿用原密钥。")
    except (OSError, ValueError) as error:
        sys.exit(f"初始化失败，{error}")
    print("已生成 /etc/jiaowoxin.env。请在受限位置单独备份主密钥。")
