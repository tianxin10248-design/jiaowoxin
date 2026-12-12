FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOST=0.0.0.0 PORT=8765
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --create-home --uid 10001 appuser
COPY public_app.py public_guide.py jiaowoxin_workflow.py ./
COPY web ./web
RUN mkdir -p logs && chown appuser logs
USER appuser
EXPOSE 8765
HEALTHCHECK --interval=60s --timeout=10s --start-period=45s --retries=3 \
  CMD python -c "import json,urllib.request as u; r=u.urlopen(u.Request('http://127.0.0.1:8765/api/guide',json.dumps({'question':'预约入口'}).encode(),{'Content-Type':'application/json'}),timeout=8); exit(0 if json.load(r).get('answer') else 1)"
CMD ["uvicorn", "public_app:app", "--host", "0.0.0.0", "--port", "8765", "--no-access-log"]
