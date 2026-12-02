"""API de la tournée de livraison optimisée — Grand Moncton.

Lancer : ``uvicorn app.main:app --reload`` depuis le dossier ``backend``.
Documentation interactive : http://localhost:8000/docs
"""

from __future__ import annotations

import logging
import time
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Iterator

from fastapi import Depends, FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from . import db
from .config import settings
from .geocoding import Geocoder, LocalGeocoder, NominatimGeocoder
from .realtime import Hub, Notifier
from .routing.demo_graph import build_demo_graph
from .routing.engine import InternalEngine, LatLon, OSRMEngine, RoutingEngine, RoutingError
from .routing.graph import RoadGraph
from .routing.optimizer import OptimizeOptions, StopInput, optimize_tour
from .schemas import (
    WINTER_FACTORS,
    DeliveryOut,
    DeliveryUpdate,
    OptimizeRequest,
    PointIn,
    RerouteRequest,
    TourCreate,
    TourOptimize,
    TourOut,
)

log = logging.getLogger("livraison")
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")


class AppState:
    graph: RoadGraph | None
    engine: RoutingEngine
    geocoder: Geocoder
    sessions: sessionmaker
    hub: Hub
    notifier: Notifier
    last_eta_check: dict[int, float]


def load_graph() -> RoadGraph:
    if settings.graph_path.exists():
        log.info("Chargement du graphe OSM : %s", settings.graph_path)
        return RoadGraph.load(settings.graph_path)
    log.warning(
        "Graphe OSM introuvable (%s) : utilisation du graphe de démonstration. "
        "Lancez scripts/build_moncton_graph.py pour la vraie carte.",
        settings.graph_path,
    )
    return build_demo_graph()


def create_app(graph: RoadGraph | None = None, database_url: str | None = None) -> FastAPI:
    state = AppState()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        state.graph = graph or load_graph()
        if settings.routing_engine == "osrm":
            state.engine = OSRMEngine(settings.osrm_url)
        else:
            state.engine = InternalEngine(state.graph)
        remote = NominatimGeocoder(settings.nominatim_url) if settings.geocoder == "nominatim" else None
        state.geocoder = Geocoder(LocalGeocoder(state.graph), remote)
        if database_url:
            eng = db.make_engine(database_url)
            state.sessions = sessionmaker(bind=eng, expire_on_commit=False)
            db.init_db(eng)
        else:
            Path(settings.graph_path).parent.mkdir(parents=True, exist_ok=True)
            state.sessions = db.SessionLocal
            db.init_db()
        state.hub = Hub()
        state.notifier = Notifier(state.hub)
        state.last_eta_check = {}
        # Construit l'adjacence à l'avance pour que la 1re requête soit rapide.
        if state.graph is not None:
            state.graph.nearest_node(state.graph.lat[0], state.graph.lon[0], "car")
        yield

    app = FastAPI(
        title="Livraison optimisée — Grand Moncton",
        version="0.1.0",
        description="Calcul de tournées (Dijkstra/A*, Held-Karp, 2-opt, OR-Tools) et suivi en temps réel.",
        lifespan=lifespan,
    )
    app.state.s = state
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def get_db() -> Iterator[Session]:
        with state.sessions() as session:
            yield session

    # ------------------------------------------------------------ utilitaires
    def run_optimize(start: PointIn, deliveries, *, vehicle, return_to_start, start_time, winter, method):
        if len(deliveries) > settings.max_deliveries:
            raise HTTPException(422, f"Maximum {settings.max_deliveries} livraisons par tournée")
        stops = [
            StopInput(d.lat, d.lon, d.service_s, d.window_start, d.window_end, d.priority) for d in deliveries
        ]
        opts = OptimizeOptions(
            profile=vehicle,
            return_to_start=return_to_start,
            start_time=start_time,
            conditions_factor=WINTER_FACTORS[winter],
            method=method,
        )
        try:
            return optimize_tour(state.engine, LatLon(start.lat, start.lon), stops, opts)
        except RoutingError as exc:
            raise HTTPException(422, str(exc)) from exc

    def tour_out(t: db.Tour, with_plan: bool = True) -> TourOut:
        return TourOut(
            id=t.id,
            name=t.name,
            created_at=t.created_at,
            start=PointIn(lat=t.start_lat, lon=t.start_lon, label=t.start_label),
            return_to_start=t.return_to_start,
            vehicle=t.vehicle,
            status=t.status,
            total_distance_m=t.total_distance_m,
            total_duration_s=t.total_duration_s,
            started_at=t.started_at,
            finished_at=t.finished_at,
            deliveries=[delivery_out(d) for d in t.deliveries],
            plan=t.plan if with_plan else None,
        )

    def delivery_out(d: db.Delivery) -> DeliveryOut:
        return DeliveryOut(
            id=d.id,
            address=d.address,
            lat=d.lat,
            lon=d.lon,
            customer_name=d.customer_name,
            phone=d.phone,
            note=d.note,
            window_start=d.window_start,
            window_end=d.window_end,
            priority=d.priority,
            service_s=d.service_s,
            optimized_rank=d.optimized_rank,
            eta=d.eta,
            status=d.status,
            proof=d.proof,
            completed_at=d.completed_at,
        )

    def get_tour(session: Session, tour_id: int) -> db.Tour:
        t = session.get(db.Tour, tour_id)
        if t is None:
            raise HTTPException(404, "Tournée introuvable")
        return t

    def apply_plan(t: db.Tour, targets: list[db.Delivery], plan: dict) -> None:
        for s in plan["stops"]:
            d = targets[s["input_index"]]
            d.optimized_rank = s["rank"]
            d.eta = datetime.fromisoformat(s["eta"])
        t.plan = plan
        t.total_distance_m = plan["summary"]["distance_m"]
        t.total_duration_s = plan["summary"]["total_time_s"]

    # ------------------------------------------------------------------ routes
    @app.get("/api/health")
    def health():
        g = state.graph
        return {
            "status": "ok",
            "engine": state.engine.name,
            "graph": g.name if g else None,
            "nodes": g.node_count if g else 0,
            "edges": len(g.edges) if g else 0,
            "bbox": g.bbox() if g else None,
        }

    @app.get("/api/geocode")
    def geocode(q: str = Query(min_length=2, max_length=200), limit: int = Query(6, ge=1, le=15)):
        """Rechercher une adresse : suggestions et coordonnées."""
        return [s.to_dict() for s in state.geocoder.search(q, limit)]

    @app.get("/api/network")
    def network(
        min_lat: float | None = None, min_lon: float | None = None,
        max_lat: float | None = None, max_lon: float | None = None,
    ):
        """Réseau routier en GeoJSON (carte de secours hors ligne)."""
        g = state.graph
        if g is None:
            raise HTTPException(404, "Pas de graphe local (moteur OSRM)")
        feats = []
        for e in g.edges:
            pts = e.coords(g.lat, g.lon, True)
            if min_lat is not None and not any(
                min_lat <= p[0] <= (max_lat or 90) and (min_lon or -180) <= p[1] <= (max_lon or 180) for p in pts
            ):
                continue
            feats.append({
                "type": "Feature",
                "properties": {"highway": e.highway, "name": e.name, "oneway": e.oneway},
                "geometry": {"type": "LineString", "coordinates": [[p[1], p[0]] for p in pts]},
            })
            if len(feats) >= 60000:
                break
        return {"type": "FeatureCollection", "features": feats}

    @app.post("/api/optimize")
    def optimize(req: OptimizeRequest):
        """Optimiser une tournée sans l'enregistrer."""
        o = req.options
        return run_optimize(
            req.start, req.deliveries, vehicle=o.vehicle, return_to_start=o.return_to_start,
            start_time=o.start_time, winter=o.winter, method=o.method,
        )

    @app.post("/api/tours", response_model=TourOut, status_code=201)
    def create_tour(req: TourCreate, session: Session = Depends(get_db)):
        """Créer une tournée : reçoit la liste des livraisons."""
        t = db.Tour(
            name=req.name, start_lat=req.start.lat, start_lon=req.start.lon, start_label=req.start.label,
            return_to_start=req.return_to_start, vehicle=req.vehicle,
        )
        t.deliveries = [db.Delivery(**d.model_dump()) for d in req.deliveries]
        session.add(t)
        session.commit()
        return tour_out(t)

    @app.get("/api/tours", response_model=list[TourOut])
    def list_tours(limit: int = Query(20, le=100), session: Session = Depends(get_db)):
        rows = session.scalars(select(db.Tour).order_by(db.Tour.created_at.desc()).limit(limit)).all()
        return [tour_out(t, with_plan=False) for t in rows]

    @app.get("/api/tours/{tour_id}", response_model=TourOut)
    def read_tour(tour_id: int, session: Session = Depends(get_db)):
        return tour_out(get_tour(session, tour_id))

    @app.delete("/api/tours/{tour_id}", status_code=204)
    def delete_tour(tour_id: int, session: Session = Depends(get_db)):
        session.delete(get_tour(session, tour_id))
        session.commit()

    @app.post("/api/tours/{tour_id}/optimize", response_model=TourOut)
    def optimize_saved(tour_id: int, req: TourOptimize, session: Session = Depends(get_db)):
        """Optimiser la tournée : ordre, géométrie, durées et heures d'arrivée."""
        t = get_tour(session, tour_id)
        if not t.deliveries:
            raise HTTPException(422, "Aucune livraison dans la tournée")
        plan = run_optimize(
            PointIn(lat=t.start_lat, lon=t.start_lon), t.deliveries, vehicle=t.vehicle,
            return_to_start=t.return_to_start, start_time=req.start_time, winter=req.winter, method=req.method,
        )
        plan["delivery_ids"] = [t.deliveries[i].id for i in plan["order"]]
        apply_plan(t, list(t.deliveries), plan)
        t.status = "planned"
        session.commit()
        return tour_out(t)

    @app.post("/api/tours/{tour_id}/reroute", response_model=TourOut)
    def reroute(tour_id: int, req: RerouteRequest, session: Session = Depends(get_db)):
        """Recalculer à partir de la position actuelle et des livraisons restantes."""
        t = get_tour(session, tour_id)
        remaining = [d for d in t.deliveries if d.status == "pending"]
        if not remaining:
            raise HTTPException(422, "Plus aucune livraison à faire")
        stops = [StopInput(d.lat, d.lon, d.service_s, d.window_start, d.window_end, d.priority) for d in remaining]
        opts = OptimizeOptions(
            profile=t.vehicle, return_to_start=t.return_to_start,
            end=LatLon(t.start_lat, t.start_lon) if t.return_to_start else None,
            conditions_factor=WINTER_FACTORS[req.winter],
        )
        try:
            plan = optimize_tour(state.engine, LatLon(req.lat, req.lon), stops, opts)
        except RoutingError as exc:
            raise HTTPException(422, str(exc)) from exc
        plan["delivery_ids"] = [remaining[i].id for i in plan["order"]]
        plan["rerouted_from"] = {"lat": req.lat, "lon": req.lon}
        done = sum(1 for d in t.deliveries if d.status != "pending")
        for s in plan["stops"]:
            s["rank"] += done
        apply_plan(t, remaining, plan)
        session.commit()
        return tour_out(t)

    @app.post("/api/tours/{tour_id}/start", response_model=TourOut)
    def start_tour(tour_id: int, session: Session = Depends(get_db)):
        t = get_tour(session, tour_id)
        t.status = "active"
        t.started_at = db.utcnow()
        session.commit()
        return tour_out(t)

    @app.post("/api/tours/{tour_id}/finish", response_model=TourOut)
    def finish_tour(tour_id: int, session: Session = Depends(get_db)):
        t = get_tour(session, tour_id)
        t.status = "done"
        t.finished_at = db.utcnow()
        session.commit()
        return tour_out(t)

    @app.patch("/api/deliveries/{delivery_id}", response_model=DeliveryOut)
    async def update_delivery(delivery_id: int, req: DeliveryUpdate, session: Session = Depends(get_db)):
        """Mettre à jour le statut d'une livraison (+ preuve de livraison)."""
        d = session.get(db.Delivery, delivery_id)
        if d is None:
            raise HTTPException(404, "Livraison introuvable")
        d.status = req.status
        d.completed_at = db.utcnow() if req.status != "pending" else None
        if req.proof is not None:
            d.proof = req.proof.model_dump(exclude_none=True)
        session.commit()
        await state.hub.broadcast(d.tour_id, {"type": "delivery", "id": d.id, "status": d.status})
        return delivery_out(d)

    @app.get("/api/tours/{tour_id}/positions")
    def positions(tour_id: int, limit: int = Query(500, le=5000), session: Session = Depends(get_db)):
        rows = session.scalars(
            select(db.Position).where(db.Position.tour_id == tour_id)
            .order_by(db.Position.recorded_at.desc()).limit(limit)
        ).all()
        return [
            {"lat": p.lat, "lon": p.lon, "speed": p.speed, "heading": p.heading, "at": p.recorded_at.isoformat()}
            for p in reversed(rows)
        ]

    @app.websocket("/ws/tours/{tour_id}")
    async def tour_socket(ws: WebSocket, tour_id: int):
        """Le livreur envoie sa position en continu ; les abonnés la reçoivent.

        Message du livreur : ``{"type": "position", "lat": .., "lon": .., "speed": .., "heading": ..}``
        """
        await ws.accept()
        await state.hub.join(tour_id, ws)
        try:
            while True:
                msg = await ws.receive_json()
                if msg.get("type") != "position":
                    continue
                lat, lon = float(msg["lat"]), float(msg["lon"])
                with state.sessions() as session:
                    session.add(db.Position(
                        tour_id=tour_id, lat=lat, lon=lon,
                        speed=msg.get("speed"), heading=msg.get("heading"),
                    ))
                    session.commit()
                    await check_eta(session, tour_id, lat, lon)
                await state.hub.broadcast(tour_id, {**msg, "tour_id": tour_id}, exclude=ws)
        except WebSocketDisconnect:
            pass
        finally:
            await state.hub.leave(tour_id, ws)

    async def check_eta(session: Session, tour_id: int, lat: float, lon: float) -> None:
        """Prévient le client quand le livreur est à moins de N minutes (au plus 1 calcul / 15 s)."""
        now = time.monotonic()
        if now - state.last_eta_check.get(tour_id, 0) < 15:
            return
        state.last_eta_check[tour_id] = now
        t = session.get(db.Tour, tour_id)
        if t is None:
            return
        pending = sorted(
            (d for d in t.deliveries if d.status == "pending"), key=lambda d: d.optimized_rank or 10**6
        )
        if not pending or pending[0].notified:
            return
        nxt = pending[0]
        try:
            T, _ = state.engine.table([LatLon(lat, lon), LatLon(nxt.lat, nxt.lon)], t.vehicle)
        except RoutingError:
            return
        minutes = T[0][1] / 60
        if minutes <= settings.notify_minutes:
            nxt.notified = True
            session.commit()
            await state.notifier.notify_customer(tour_id, nxt.id, nxt.phone, max(1, round(minutes)))

    # ----------------------------------------------- application web (build)
    web_dist = Path(__file__).resolve().parent.parent.parent / "web" / "dist"
    if web_dist.exists():
        app.mount("/assets", StaticFiles(directory=web_dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            f = web_dist / path
            if path and f.is_file():
                return FileResponse(f)
            return FileResponse(web_dist / "index.html")

    return app


app = create_app()
