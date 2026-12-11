# 交我心校园心理服务助手

当前默认启动完整版：心理支持对话、心理测评、咨询师资料与排班快照、校方官方预约入口、活动与资源。模拟咨询预约已移除；查看老师后直接进入学校平台办理。

## 本地启动

使用 Python 3.12，在项目目录运行：

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
DEMO_PORT=8767 .venv/bin/python start_jiaowoxin.py
```

已安装依赖时只需最后一行。打开 http://127.0.0.1:8767/ 。默认不指定 DEMO_PORT 时尝试 8765、8766 或空闲端口，以启动窗口打印的地址为准。

Windows 可双击“双击启动交我心.bat”，或运行“启动交我心.ps1”。“配置并启动模型.ps1”也使用同一入口，不再要求逐次输入 API。

## 学校模型配置

默认服务地址为 `https://models.sjtu.edu.cn/api/v1`，模型为 `deepseek-chat`。服务自动读取本机 `交我心数据/model_config.json`，或使用维护人员设置的 LLM_BASE_URL、LLM_MODEL、LLM_API_KEY 环境变量。网页不提供模型配置表单。

私密文件格式（仅占位符）：

```json
{"base_url":"https://models.sjtu.edu.cn/api/v1","model":"deepseek-chat","key":"在服务器私下填写密钥"}
```

私密配置被 Git 忽略；不要将真实密钥写进源码、前端或分享包。新电脑或服务器需单独配置一次，之后重启自动加载。没有有效配置或请求失败时显示错误，不使用固定模板冒充模型回复。

## 咨询师资料

`school_consultation_snapshot.json` 收录 2026-12-11 核对的 42 位咨询师和 87 个具体时段。首页聊天可以查询资料；「功能 → 咨询师资料与排班」显示完整目录、筛选和官方预约链接。排班是快照，当前名额以校方系统为准。应用不会提交、占用或确认学校号源。

首页输入的消息统一经 openJiuwen 调用大模型，不再按关键词直接生成排班表或固定话术。服务端将全部咨询师的结构化资料、采集日期和近期对话提供给模型，让它按需要解释老师推荐和排班追问。功能页仍使用结构化查询展示目录。资料读取失败时模型会收到缺失说明；模型服务异常时显示错误，不冒充生成回答。紧急支持入口可独立显示，不替换模型正文。

## 心理知识库

首页模型对话已接入精简心理知识库：15 条知识卡、10 个 WHO、NHS、NIMH 与交大官方来源，覆盖学习压力、人际关系、适应困难、情绪理解、求助与预约。中文摘要与校园适配尚未经心理专业人员审阅；用于一般支持与心理教育，不用于诊断或治疗。

每轮在本地使用中文双字切分、BM25 和维护的检索词选出最多 3 条相关资料，连同使用边界、来源和对话交给当前模型生成回答。简短追问可承接学生前文；没有相关资料时不强行引用。此过程不会训练或修改模型参数，也不需要额外向量服务；措辞差异较大的问题可能漏检。

可读内容及选材说明见 [心理知识库-精简版与来源](docs/心理知识库-精简版与来源.md)，维护文件为 `knowledge/psychology_core.json`。咨询师排班仍使用独立资料，实时名额以校方系统为准。

## 验证

```sh
.venv/bin/python -m unittest test_psychology_knowledge test_chat_model test_model_settings test_school_consultation test_public
node --test test_chat_stream.cjs
```

更新和验收详情见 `docs/本轮更新-移除模拟预约与默认模型.md`。

## 独立公开服务指南

`public_app.py` 和 Dockerfile 保留为独立的公开资料问答版本，不是上述完整版。它不需要模型密钥，模拟预约路由也已移除：

```sh
.venv/bin/python -m uvicorn public_app:app --host 127.0.0.1 --port 8765 --no-access-log
docker build -t jiaowoxin-guide .
docker run --rm -p 127.0.0.1:8765:8765 jiaowoxin-guide
```

此仓库更新不代表云主机已部署；云端服务需要单独更新和重启。
