# Image unique : API FastAPI + application web (PWA). Déployable sur Railway / Render / AWS.
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ .
ARG VITE_MAP_STYLE
ENV VITE_MAP_STYLE=$VITE_MAP_STYLE
RUN npm run build

FROM python:3.12-slim
WORKDIR /app/backend
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# Inclut backend/data/ : vraie carte et adresses du Grand Moncton (OpenStreetMap, versionnées).
COPY backend/ .
COPY --from=web /web/dist /app/web/dist
ENV PYTHONUNBUFFERED=1 PORT=8000 \
    DATABASE_URL=sqlite:////data/livraison.db \
    JWT_SECRET_PATH=/data/.jwt_secret
RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT', '8000'))"
# Un seul processus : les WebSockets et la circulation sont gardés en mémoire.
# --proxy-headers : derrière l'HTTPS de l'hébergeur (Fly, Render, ALB…).
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
