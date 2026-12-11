"""Default launcher for the complete Jiaowoxin application."""
import runpy
from pathlib import Path

if __name__ == "__main__":
    runpy.run_path(str(Path(__file__).with_name("启动模型演示.py")), run_name="__main__")
