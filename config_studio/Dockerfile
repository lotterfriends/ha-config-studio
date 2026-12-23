FROM python:3.13-alpine

RUN pip install --no-cache-dir --only-binary=:all: aiohttp==3.14.5

ARG BUILD_VERSION=dev
ENV BUILD_VERSION=${BUILD_VERSION}

COPY app /app

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
HEALTHCHECK --interval=60s --timeout=5s \
    CMD wget -q -O /dev/null http://127.0.0.1:8099/health || exit 1

CMD ["python3", "/app/server.py"]
