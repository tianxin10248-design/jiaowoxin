"""Server-only model configuration; credentials are never served to the browser."""
import json
import os
from pathlib import Path

DEFAULT_BASE_URL = "https://models.sjtu.edu.cn/api/v1"
DEFAULT_MODEL = "deepseek-chat"
PRIVATE_CONFIG = Path(__file__).with_name("交我心数据") / "model_config.json"


def load_model_config(path=None, environ=None):
    env = os.environ if environ is None else environ
    path = Path(path) if path is not None else PRIVATE_CONFIG
    saved = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    if not isinstance(saved, dict):
        raise ValueError("模型配置文件格式有误")
    config = {
        "base_url": env.get("LLM_BASE_URL") or saved.get("base_url") or DEFAULT_BASE_URL,
        "model": env.get("LLM_MODEL") or saved.get("model") or DEFAULT_MODEL,
        "key": env.get("LLM_API_KEY") or saved.get("key") or "",
    }
    if any(not isinstance(value, str) for value in config.values()):
        raise ValueError("模型配置字段必须为字符串")
    return {key: value.strip().rstrip("/") if key == "base_url" else value.strip()
            for key, value in config.items()}
