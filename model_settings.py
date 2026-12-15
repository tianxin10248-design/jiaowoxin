"""Server-only model configuration; credentials are never served to the browser."""
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

DEFAULT_BASE_URL = "https://models.sjtu.edu.cn/api/v1"
DEFAULT_MODEL = "deepseek-chat"
FLASH_BASE_URL = "https://api.deepseek.com"
FLASH_MODEL = "deepseek-flash"
FLASH_RECIPIENT = "DeepSeek 官方服务（Flash）"
MINIMAX_BASE_URL = "https://api.minimax.cn/v1"
MINIMAX_MODEL = "MiniMax-M4"
PRIVATE_CONFIG = Path(__file__).with_name("交我心数据") / "model_config.json"


def model_disclosure(base_url):
    """Return the display name and consent version for the pinned recipient."""
    if base_url == MINIMAX_BASE_URL:
        return "MiniMax 国内官方服务（MiniMax-M4）", "MiniMax-M4 国内版 1.0"
    if base_url == FLASH_BASE_URL:
        return FLASH_RECIPIENT, "DeepSeek Flash 1.0"
    return "交大「致远一号」", "校内模型服务 1.0"


def completion_options(base_url, payload):
    if base_url == MINIMAX_BASE_URL:
        # M4 fixes temperature and always reasons. Keep reasoning separate from the JSON reply.
        payload.pop("temperature", None)
        payload["reasoning_effort"] = "low"
    elif urlsplit(base_url).hostname == "api.deepseek.com":
        payload["thinking"] = {"type": "disabled"}


def allowed_endpoint(value, environ=None):
    """Only local development or an explicitly approved remote API base."""
    env = os.environ if environ is None else environ
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        return False
    if (not url.hostname or url.username is not None or port == 0 or
            any(c in value for c in "\\?#") or not value.isascii() or
            any(c.isspace() or not c.isprintable() for c in value)):
        return False
    if url.hostname in ("127.0.0.1", "localhost", "::1"):
        host = "[::1]" if url.hostname == "::1" else url.hostname
        authority = f"{host}:{port}" if port is not None else host
        return url.scheme in ("http", "https") and url.netloc.lower() == authority
    approved = env.get("LLM_ALLOWED_BASE_URL", "").strip().rstrip("/")
    return url.scheme == "https" and value == approved


def load_model_config(path=None, environ=None):
    env = os.environ if environ is None else environ
    path = Path(path) if path is not None else PRIVATE_CONFIG
    if path.exists() and os.name == "posix":
        stat = path.stat()
        if stat.st_uid != os.geteuid() or stat.st_mode & 0o077:
            raise ValueError("请核对私密配置的所有者并将权限设为 0600")
    saved = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    if not isinstance(saved, dict):
        raise ValueError("模型配置文件格式有误")
    if any(not isinstance(saved.get(k, ""), str) for k in ("base_url", "model", "key")):
        raise ValueError("模型配置字段必须为字符串")
    config = {
        "base_url": env.get("LLM_BASE_URL", "").strip() or saved.get("base_url") or DEFAULT_BASE_URL,
        "model": env.get("LLM_MODEL", "").strip() or saved.get("model") or DEFAULT_MODEL,
        "key": env.get("LLM_API_KEY", "").strip() or saved.get("key") or "",
    }
    if not config["base_url"].strip() or not config["model"].strip():
        raise ValueError("模型地址和名称不能为空白")
    return {key: value.strip().rstrip("/") if key == "base_url" else value.strip()
            for key, value in config.items()}
