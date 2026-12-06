from pathlib import Path
import runpy

entry = Path(__file__).with_name('启动模型演示.py')
runpy.run_path(str(entry), run_name='__main__')
