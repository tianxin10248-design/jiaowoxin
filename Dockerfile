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
CMD ["uvicorn", "public_app:app", "--host", "0.0.0.0", "--port", "8765", "--no-access-log"]
