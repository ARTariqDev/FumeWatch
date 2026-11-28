# fume_Detection - FireWatch tracker + fire models + PM2.5 change model (Azure Container Apps)
FROM python:3.12-slim

# rasterio's wheel needs libexpat, which the slim image does not include
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 1000 app
WORKDIR /home/app/service

COPY --chown=app requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=app . .
USER app
ENV PYTHONUNBUFFERED=1 PORT=8000

EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=10s --start-period=60s CMD python -c "import urllib.request,os; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/health', timeout=8)"
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1"]
