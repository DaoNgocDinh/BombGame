# Stage 1: Build React + TypeScript + Vite frontend bundle
FROM node:20-alpine AS frontend-build
WORKDIR /src
COPY . /tmp/ctx
RUN if [ -d /tmp/ctx/app/frontend ]; then \
      cp -R /tmp/ctx/app/frontend/. /src/; \
    else \
      cp -R /tmp/ctx/frontend/. /src/; \
    fi \
    && rm -rf /tmp/ctx
RUN npm install --no-audit --no-fund && npm run build

# Stage 2: Single-port Python FastAPI + Uvicorn runtime serving /api/* and dist/
FROM python:3.12-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000 \
    BOMBANANA_DB_PATH=/data/bombanana.db \
    HOST_PIN=1234 \
    PYTHONPATH=/srv

WORKDIR /srv
COPY . /tmp/ctx
RUN mkdir -p /srv/app /data \
    && if [ -d /tmp/ctx/app/backend ]; then \
         cp /tmp/ctx/app/requirements.txt /srv/app/requirements.txt && \
         cp -R /tmp/ctx/app/backend /srv/app/backend; \
       else \
         cp /tmp/ctx/requirements.txt /srv/app/requirements.txt && \
         cp -R /tmp/ctx/backend /srv/app/backend; \
       fi \
    && rm -rf /tmp/ctx \
    && pip install --no-cache-dir -r /srv/app/requirements.txt

COPY --from=frontend-build /src/dist /srv/app/frontend/dist

EXPOSE 8000

CMD ["sh", "-c", "exec uvicorn app.backend.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
