"""Operator-only bootstrap. Never grant by a username that does not yet exist."""
import argparse
from pathlib import Path
from fastapi import HTTPException
from start_competition import master_key
from .care import grant, install_schema
from .store import Store

def main():
    parser = argparse.ArgumentParser(description="为已核实、已注册的独立账号设置服务管理权限")
    parser.add_argument("action", choices=["grant","revoke"])
    parser.add_argument("username")
    parser.add_argument("--data-dir", required=True, type=Path)
    args = parser.parse_args()
    if not all((args.data_dir / f).is_file() for f in ("identity.sqlite3","records.sqlite3")):
        parser.error("请核对正式账号数据目录。")
    store = Store(args.data_dir, master_key(args.data_dir, development=True), "urn:jwx:members")
    install_schema(store)
    try:
        with store.tx() as db:
            grant(db, store, args.username, args.action=="grant")
    except HTTPException as error:
        parser.error(error.detail)
    print("管理权限已更新，请重新登录。")

if __name__ == "__main__":
    main()
