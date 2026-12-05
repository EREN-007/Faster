# Image unique : API FastAPI + application web (PWA). Déployable sur Railway / Render / AWS.
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ .
ARG VITE_MAP_STYLE
ENV VITE_MAP_STYLE=$VITE_MAP_STYLE
RUN npm run build

# Vraie carte du Grand Moncton (OpenStreetMap), téléchargée au moment du build.
# Si OpenStreetMap ne répond pas, le build continue : l'API utilisera la carte de démonstration.
# Désactiver : --build-arg OSM_GRAPH=0
FROM python:3.12-slim AS graph
ARG OSM_GRAPH=1
WORKDIR /build
COPY backend/requirements-osm.txt ./
RUN mkdir -p /out && if [ "$OSM_GRAPH" = "1" ]; then pip install --no-cache-dir -r requirements-osm.txt; fi
COPY backend/app ./app
COPY backend/scripts ./scripts
RUN if [ "$OSM_GRAPH" = "1" ]; then \
      timeout 900 python scripts/build_moncton_graph.py --out /out/moncton.graph.json \
      || echo "Carte OSM indisponible : carte de démonstration utilisée"; \
    fi

FROM python:3.12-slim
WORKDIR /app/backend
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ .
COPY --from=web /web/dist /app/web/dist
COPY --from=graph /out /app/graph
ENV PYTHONUNBUFFERED=1 PORT=8000 \
    DATABASE_URL=sqlite:////data/livraison.db \
    GRAPH_PATH=/app/graph/moncton.graph.json \
    JWT_SECRET_PATH=/data/.jwt_secret
RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT', '8000'))"
# Un seul processus : les WebSockets et la circulation sont gardés en mémoire.
# --proxy-headers : derrière l'HTTPS de l'hébergeur (Fly, Render, ALB…).
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
