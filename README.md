# 交我心应用原型 Demo

这是「交我心」校园心理服务应用原型的可上传源码包。项目包含学生端网页、Python 本地服务、咨询时段查询工作流和本地演示数据。

## 快速启动

### Windows

1. 安装 Python 3.12。
2. 在本目录打开 PowerShell，创建环境并安装依赖：

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

3. 双击 `双击启动交我心.bat`，或运行：

```powershell
.\启动交我心.ps1
```

4. 浏览器打开 `http://127.0.0.1:8765/`。

如果暂时没有模型接口，可以直接双击 `心理中心智能体交互原型.html` 浏览预设交互；完整对话需要启动本地 Python 服务。

## 模型配置

在应用内配置兼容 OpenAI Chat Completions 的模型基础地址、模型 ID 和 API Key。也可以在启动服务前设置 `LLM_BASE_URL`、`LLM_MODEL` 和 `LLM_API_KEY` 环境变量。不要把真实密钥写入代码或提交到 GitHub。

## openJiuwen 工作流

咨询时段问答使用 openJiuwen Agent Core 的 `Runner` 执行“读取排班 → 生成回复”工作流。学生选择时段后仍需在页面中核对并确认，模型文字不能直接改变预约状态。详见 `openJiuwen接入说明.md`。

## 目录说明

- `心理中心智能体交互原型.html`：网页原型
- `启动模型演示.py`：本地服务入口
- `jiaowoxin_workflow.py`：openJiuwen 工作流
- `local_service_store.py`：本地记录存储
- `交我心数据/服务记录.json`：空的初始演示数据
- `交我心首页设计示意.png`：界面示意图

本包不包含虚拟环境、缓存、日志、历史版本和个人服务记录。
