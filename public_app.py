"""Public service navigation. Only explicitly listed routes are served."""
from pathlib import Path
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from jiaowoxin_workflow import BookingWorkflowError, run_readonly_workflow
from public_guide import answer, topics

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
WEB = Path(__file__).with_name("web")

class Question(BaseModel):
    question: str = Field(min_length=1, max_length=400)

@app.middleware("http")
async def response_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.update({
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    })
    return response

@app.get("/")
def home():
    return FileResponse(WEB / "index.html")

@app.get("/assets/{name}")
def asset(name: str):
    if name not in {"style.css", "guide.js"}:
        raise HTTPException(404)
    return FileResponse(WEB / name)

@app.post("/api/guide")
async def guide(data: Question):
    question = data.question.strip()
    if not question:
        raise HTTPException(422, "请输入问题")
    try:
        return await run_readonly_workflow(lambda: topics(question), answer,
                                           workflow_id="jiaowoxin-guide", name="校方公开服务指南")
    except BookingWorkflowError:
        raise HTTPException(503, "问答暂不可用。请在交我办搜索“心理咨询”。") from None
