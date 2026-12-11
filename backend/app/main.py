"""API de la tournée de livraison optimisée — Grand Moncton.

Lancer : ``uvicorn app.main:app --reload`` depuis le dossier ``backend``.
Documentation interactive : http://localhost:8000/docs
"""

from __future__ import annotations

import asyncio
import logging
import time
from contextlib import asynccontextmanager, suppress
from datetime import datetime
from pathlib import Path
from typing import Iterator
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, sessionmaker

from . import db
from .config import settings
from .geocoding import Geocoder, LocalGeocoder, NominatimGeocoder
from .realtime import ALL_TOURS, ExpoPush, Hub, Notifier, SendResult, TwilioSms
from .routing.demo_graph import build_demo_graph
from .routing.engine import InternalEngine, LatLon, OSRMEngine, RoutingEngine, RoutingError
from .routing.graph import RoadGraph, profile_key
from .routing.optimizer import OptimizeOptions, StopInput, optimize_tour
from .routing.tsp import Problem
from .routing.vrp import solve_vrp
from .schemas import (
    WINTER_FACTORS,
    DeliveryOut,
    DeliveryUpdate,
    DispatchIn,
    DispatchOut,
    LoginIn,
    MePatch,
    OptimizeRequest,
    PointIn,
    RegisterIn,
    RerouteRequest,
    TokenOut,
    TourCreate,
    TourOptimize,
    TourOut,
    TrafficReportIn,
    UserOut,
)
from .security import (
    TokenError,
    check_track_token,
    create_token,
    decode_token,
    hash_password,
    load_secret,
    track_token,
    verify_password,
)
from .traffic import TomTomProvider, TrafficManager

log = logging.getLogger("livraison")
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")


class _RedactSecrets(logging.Filter):
    """Masque les jetons passés dans l'URL des WebSockets (?token=…, ?t=…) dans les journaux d'accès."""

    _re = __import__("re").compile(r"([?&](?:token|t)=)[^&\s\"]+")

    def filter(self, record: logging.LogRecord) -> bool:
        if record.args:
            record.args = tuple(self._re.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args)
        if isinstance(record.msg, str):
            record.msg = self._re.sub(r"\1***", record.msg)
        return True


for _name in ("uvicorn.access", "uvicorn.error"):
    logging.getLogger(_name).addFilter(_RedactSecrets())


class AppState:
    graph: RoadGraph | None
    engine: RoutingEngine
    geocoder: Geocoder
    sessions: sessionmaker
    hub: Hub
    notifier: Notifier
    traffic: TrafficManager
    secret: bytes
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


def load_addresses() -> list[list]:
    """Numéros civiques réels (OSM) ; liste vide si le fichier n'est pas là."""
    import gzip
    import json

    p = settings.addresses_path
    if not p.exists():
        log.warning("Adresses OSM introuvables (%s) : géocodage par rue seulement.", p)
        return []
    with gzip.open(p, "rt", encoding="utf-8") if str(p).endswith(".gz") else open(p, encoding="utf-8") as fh:
        rows = json.load(fh)
    log.info("%d adresses civiques chargées", len(rows))
    return rows


def create_app(
    graph: RoadGraph | None = None,
    database_url: str | None = None,
    secret: bytes | None = None,
    notifier: Notifier | None = None,
    traffic_provider: TomTomProvider | None = None,
) -> FastAPI:
    state = AppState()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        state.graph = graph or load_graph()
        if settings.routing_engine == "osrm":
            state.engine = OSRMEngine(settings.osrm_url)
        else:
            state.engine = InternalEngine(state.graph)
        remote = NominatimGeocoder(settings.nominatim_url) if settings.geocoder == "nominatim" else None
        state.geocoder = Geocoder(LocalGeocoder(state.graph, [] if graph is not None else load_addresses()), remote)
        if database_url:
            eng = db.make_engine(database_url)
            state.sessions = sessionmaker(bind=eng, expire_on_commit=False)
            db.init_db(eng)
        else:
            Path(settings.graph_path).parent.mkdir(parents=True, exist_ok=True)
            state.sessions = db.SessionLocal
            db.init_db()
        state.secret = secret or load_secret(settings.jwt_secret_path)
        state.hub = Hub()
        sms = (
            TwilioSms(settings.twilio_sid, settings.twilio_token, settings.twilio_from)
            if settings.twilio_sid and settings.twilio_token and settings.twilio_from else None
        )
        push = ExpoPush(settings.expo_access_token or None) if settings.push_enabled else None
        state.notifier = notifier or Notifier(state.hub, sms, push, settings.public_url)
        state.notifier.hub = state.hub
        provider = traffic_provider or (TomTomProvider(settings.tomtom_api_key) if settings.tomtom_api_key else None)
        state.traffic = TrafficManager(state.graph if isinstance(state.engine, InternalEngine) else None, provider)
        state.last_eta_check = {}
        if state.graph is not None:
            state.graph.nearest_node(state.graph.lat[0], state.graph.lon[0], "car")
        task = asyncio.create_task(state.traffic.run(settings.traffic_refresh_s if provider else 60))
        log.info(
            "Notifications : SMS %s, push %s — circulation : %s",
            "Twilio" if sms else "désactivé", "Expo" if push else "désactivé",
            "TomTom" if provider else "signalements + profil horaire",
        )
        yield
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task

    app = FastAPI(
        title="Livraison optimisée — Grand Moncton",
        version="0.2.0",
        description="Calcul de tournées (Dijkstra/A*, Held-Karp, 2-opt, OR-Tools), répartition entre livreurs, "
        "circulation en temps réel, suivi et notifications.",
        lifespan=lifespan,
    )
    app.state.s = state
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.cors_origins),
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # ============================================================ dépendances
    def get_db() -> Iterator[Session]:
        with state.sessions() as session:
            yield session

    def user_from_token(session: Session, token: str | None) -> db.User:
        if not token:
            raise HTTPException(401, "Connexion requise", headers={"WWW-Authenticate": "Bearer"})
        try:
            data = decode_token(state.secret, token)
        except TokenError as exc:
            raise HTTPException(401, str(exc), headers={"WWW-Authenticate": "Bearer"}) from exc
        user = session.get(db.User, int(data["sub"]))
        if user is None or not user.active:
            raise HTTPException(401, "Compte inconnu ou désactivé")
        return user

    def current_user(
        authorization: str | None = Header(default=None), session: Session = Depends(get_db)
    ) -> db.User:
        token = authorization[7:] if authorization and authorization.lower().startswith("bearer ") else None
        return user_from_token(session, token)

    def dispatcher(user: db.User = Depends(current_user)) -> db.User:
        if user.role != "dispatcher":
            raise HTTPException(403, "Réservé aux répartiteurs")
        return user

    def can_access(user: db.User, t: db.Tour) -> bool:
        return user.role == "dispatcher" or t.user_id == user.id or t.created_by == user.id

    def get_tour(session: Session, tour_id: int, user: db.User) -> db.Tour:
        t = session.get(db.Tour, tour_id)
        if t is None or not can_access(user, t):
            raise HTTPException(404, "Tournée introuvable")
        return t

    # ============================================================ utilitaires
    def user_out(u: db.User) -> UserOut:
        return UserOut(id=u.id, name=u.name, email=u.email, role=u.role, vehicle=u.vehicle,
                       phone=u.phone, lang=u.lang, has_push=bool(u.push_token))

    def delivery_out(d: db.Delivery, public: bool = False) -> DeliveryOut:
        return DeliveryOut(
            id=d.id, address=d.address, lat=d.lat, lon=d.lon,
            customer_name="" if public else d.customer_name,
            phone="" if public else d.phone,
            note="" if public else d.note,
            window_start=d.window_start, window_end=d.window_end, priority=d.priority, service_s=d.service_s,
            optimized_rank=d.optimized_rank, eta=d.eta, status=d.status,
            proof=None if public else d.proof, completed_at=d.completed_at,
        )

    def tour_out(session: Session, t: db.Tour, with_plan: bool = True, public: bool = False) -> TourOut:
        driver = session.get(db.User, t.user_id) if t.user_id else None
        return TourOut(
            id=t.id, user_id=t.user_id, driver_name=driver.name if driver else None,
            dispatch_id=t.dispatch_id, track_token=None if public else track_token(state.secret, t.id),
            name=t.name, created_at=t.created_at,
            start=PointIn(lat=t.start_lat, lon=t.start_lon, label=t.start_label),
            return_to_start=t.return_to_start, vehicle=t.vehicle, status=t.status,
            total_distance_m=t.total_distance_m, total_duration_s=t.total_duration_s,
            started_at=t.started_at, finished_at=t.finished_at,
            deliveries=[delivery_out(d, public) for d in t.deliveries],
            plan=t.plan if with_plan else None,
        )

    def stops_of(deliveries) -> list[StopInput]:
        return [StopInput(d.lat, d.lon, d.service_s, d.window_start, d.window_end, d.priority) for d in deliveries]

    def run_optimize(start: PointIn, deliveries, *, vehicle, return_to_start, start_time, winter, method,
                     end: LatLon | None = None):
        if len(deliveries) > settings.max_deliveries:
            raise HTTPException(422, f"Maximum {settings.max_deliveries} livraisons par tournée")
        opts = OptimizeOptions(
            profile=vehicle, return_to_start=return_to_start, end=end, start_time=start_time,
            conditions_factor=WINTER_FACTORS[winter], method=method, timezone=settings.timezone,
        )
        try:
            plan = optimize_tour(state.engine, LatLon(start.lat, start.lon), stops_of(deliveries), opts)
        except RoutingError as exc:
            raise HTTPException(422, str(exc)) from exc
        plan["traffic_version"] = state.traffic.version
        return plan

    def apply_plan(t: db.Tour, targets: list[db.Delivery], plan: dict) -> None:
        for s in plan["stops"]:
            d = targets[s["input_index"]]
            d.optimized_rank = s["rank"]
            d.eta = datetime.fromisoformat(s["eta"])
        t.plan = plan
        t.total_distance_m = plan["summary"]["distance_m"]
        t.total_duration_s = plan["summary"]["total_time_s"]

    def record(session: Session, res: SendResult, body: str, recipient: str, **ids) -> None:
        session.add(db.Notification(channel=res.channel, status=res.status, detail=res.detail,
                                    body=body, recipient=recipient, **ids))
        session.commit()

    async def notify_driver(session: Session, driver: db.User, title: str, body: str, data: dict) -> None:
        res = await state.notifier.driver(driver.push_token, title, body, data)
        record(session, res, f"{title} — {body}", driver.push_token or driver.email,
               user_id=driver.id, tour_id=data.get("tour_id"))

    # ====================================================== authentification
    @app.post("/api/auth/register", response_model=TokenOut, status_code=201)
    def register(req: RegisterIn, session: Session = Depends(get_db),
                 authorization: str | None = Header(default=None)):
        """Créer un compte. Le premier compte devient répartiteur ; ensuite, seul un
        répartiteur peut créer un autre répartiteur (ou des livreurs si l'inscription libre est fermée)."""
        first = session.scalar(select(func.count(db.User.id))) == 0
        caller = None
        if authorization and authorization.lower().startswith("bearer "):
            caller = user_from_token(session, authorization[7:])
        is_dispatcher = caller is not None and caller.role == "dispatcher"
        role = "dispatcher" if first else req.role
        if not first and role == "dispatcher" and not is_dispatcher:
            raise HTTPException(403, "Seul un répartiteur peut créer un compte répartiteur")
        if not first and not settings.allow_signup and not is_dispatcher:
            raise HTTPException(403, "Inscriptions fermées : demandez un compte à votre répartiteur")
        email = req.email.strip().lower()
        if session.scalar(select(db.User).where(db.User.email == email)):
            raise HTTPException(409, "Ce courriel est déjà utilisé")
        u = db.User(name=req.name.strip(), email=email, password_hash=hash_password(req.password), role=role,
                    phone=req.phone, vehicle=req.vehicle)
        session.add(u)
        session.commit()
        return TokenOut(token=create_token(state.secret, str(u.id), u.role), user=user_out(u))

    @app.post("/api/auth/login", response_model=TokenOut)
    def login(req: LoginIn, session: Session = Depends(get_db)):
        u = session.scalar(select(db.User).where(db.User.email == req.email.strip().lower()))
        if u is None or not u.active or not verify_password(req.password, u.password_hash):
            raise HTTPException(401, "Courriel ou mot de passe incorrect")
        return TokenOut(token=create_token(state.secret, str(u.id), u.role), user=user_out(u))

    @app.get("/api/auth/me", response_model=UserOut)
    def me(user: db.User = Depends(current_user)):
        return user_out(user)

    @app.patch("/api/auth/me", response_model=UserOut)
    def patch_me(req: MePatch, user: db.User = Depends(current_user), session: Session = Depends(get_db)):
        """Mettre à jour son profil, dont le jeton push de l'application mobile."""
        for k, v in req.model_dump(exclude_none=True).items():
            setattr(user, k, v or None if k == "push_token" else v)
        session.merge(user)
        session.commit()
        return user_out(user)

    @app.get("/api/users", response_model=list[UserOut])
    def list_users(role: str | None = None, _: db.User = Depends(dispatcher), session: Session = Depends(get_db)):
        q = select(db.User).where(db.User.active.is_(True)).order_by(db.User.name)
        if role:
            q = q.where(db.User.role == role)
        return [user_out(u) for u in session.scalars(q)]

    # ================================================================ public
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
            "traffic": "tomtom" if state.traffic.provider else "reports",
            "sms": state.notifier.sms is not None,
            "push": state.notifier.push is not None,
        }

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

    @app.get("/api/track/{tour_id}", response_model=TourOut)
    def track(tour_id: int, t: str = Query(...), session: Session = Depends(get_db)):
        """Suivi public d'une tournée (lien envoyé au client par SMS) — sans données personnelles."""
        tour = session.get(db.Tour, tour_id)
        if tour is None or not check_track_token(state.secret, tour_id, t):
            raise HTTPException(404, "Lien de suivi invalide")
        return tour_out(session, tour, public=True)

    # ======================================================= géocodage, calcul
    @app.get("/api/geocode")
    def geocode(q: str = Query(min_length=2, max_length=200), limit: int = Query(6, ge=1, le=15),
                _: db.User = Depends(current_user)):
        """Rechercher une adresse : suggestions et coordonnées."""
        return [s.to_dict() for s in state.geocoder.search(q, limit)]

    @app.post("/api/optimize")
    def optimize(req: OptimizeRequest, _: db.User = Depends(current_user)):
        """Optimiser une tournée sans l'enregistrer."""
        o = req.options
        return run_optimize(
            req.start, req.deliveries, vehicle=o.vehicle, return_to_start=o.return_to_start,
            start_time=o.start_time, winter=o.winter, method=o.method,
        )

    # ================================================================ tournées
    @app.post("/api/tours", response_model=TourOut, status_code=201)
    async def create_tour(req: TourCreate, user: db.User = Depends(current_user), session: Session = Depends(get_db)):
        """Créer une tournée. Un répartiteur peut l'assigner à un livreur (``driver_id``)."""
        driver = user
        if req.driver_id and req.driver_id != user.id:
            if user.role != "dispatcher":
                raise HTTPException(403, "Seul un répartiteur peut assigner une tournée")
            driver = session.get(db.User, req.driver_id)
            if driver is None:
                raise HTTPException(404, "Livreur introuvable")
        t = db.Tour(
            name=req.name, start_lat=req.start.lat, start_lon=req.start.lon, start_label=req.start.label,
            return_to_start=req.return_to_start, vehicle=req.vehicle, user_id=driver.id, created_by=user.id,
        )
        t.deliveries = [db.Delivery(**d.model_dump()) for d in req.deliveries]
        session.add(t)
        session.commit()
        if driver.id != user.id:
            await notify_driver(session, driver, "Nouvelle tournée", f"{t.name} : {len(t.deliveries)} livraisons",
                                {"tour_id": t.id, "type": "tour_assigned"})
        return tour_out(session, t)

    @app.get("/api/tours", response_model=list[TourOut])
    def list_tours(limit: int = Query(20, le=200), mine: bool = False, status: str | None = None,
                   user: db.User = Depends(current_user), session: Session = Depends(get_db)):
        q = select(db.Tour).order_by(db.Tour.created_at.desc()).limit(limit)
        if user.role != "dispatcher" or mine:
            q = q.where(or_(db.Tour.user_id == user.id, db.Tour.created_by == user.id))
        if status:
            q = q.where(db.Tour.status.in_(status.split(",")))
        return [tour_out(session, t, with_plan=False) for t in session.scalars(q)]

    @app.get("/api/tours/{tour_id}", response_model=TourOut)
    def read_tour(tour_id: int, user: db.User = Depends(current_user), session: Session = Depends(get_db)):
        return tour_out(session, get_tour(session, tour_id, user))

    @app.delete("/api/tours/{tour_id}", status_code=204)
    def delete_tour(tour_id: int, user: db.User = Depends(current_user), session: Session = Depends(get_db)):
        session.delete(get_tour(session, tour_id, user))
        session.commit()

    @app.post("/api/tours/{tour_id}/optimize", response_model=TourOut)
    def optimize_saved(tour_id: int, req: TourOptimize, user: db.User = Depends(current_user),
                       session: Session = Depends(get_db)):
        """Optimiser la tournée : ordre, géométrie, durées et heures d'arrivée."""
        t = get_tour(session, tour_id, user)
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
        return tour_out(session, t)

    @app.post("/api/tours/{tour_id}/reroute", response_model=TourOut)
    async def reroute(tour_id: int, req: RerouteRequest, user: db.User = Depends(current_user),
                      session: Session = Depends(get_db)):
        """Recalculer à partir de la position actuelle et des livraisons restantes
        (en tenant compte de la circulation du moment)."""
        t = get_tour(session, tour_id, user)
        remaining = [d for d in t.deliveries if d.status == "pending"]
        if not remaining:
            raise HTTPException(422, "Plus aucune livraison à faire")
        end = LatLon(t.start_lat, t.start_lon) if t.return_to_start else None
        plan = await run_in_threadpool(
            run_optimize, PointIn(lat=req.lat, lon=req.lon), remaining, vehicle=t.vehicle,
            return_to_start=t.return_to_start, start_time=None, winter=req.winter, method="auto", end=end,
        )
        plan["delivery_ids"] = [remaining[i].id for i in plan["order"]]
        plan["rerouted_from"] = {"lat": req.lat, "lon": req.lon}
        done = sum(1 for d in t.deliveries if d.status != "pending")
        for s in plan["stops"]:
            s["rank"] += done
        apply_plan(t, remaining, plan)
        session.commit()
        await state.hub.broadcast(t.id, {"type": "rerouted"})
        return tour_out(session, t)

    @app.post("/api/tours/{tour_id}/start", response_model=TourOut)
    async def start_tour(tour_id: int, user: db.User = Depends(current_user), session: Session = Depends(get_db)):
        t = get_tour(session, tour_id, user)
        t.status = "active"
        t.started_at = db.utcnow()
        session.commit()
        await state.hub.broadcast(t.id, {"type": "status", "status": t.status})
        return tour_out(session, t)

    @app.post("/api/tours/{tour_id}/finish", response_model=TourOut)
    async def finish_tour(tour_id: int, user: db.User = Depends(current_user), session: Session = Depends(get_db)):
        t = get_tour(session, tour_id, user)
        t.status = "done"
        t.finished_at = db.utcnow()
        session.commit()
        await state.hub.broadcast(t.id, {"type": "status", "status": t.status})
        return tour_out(session, t)

    @app.patch("/api/deliveries/{delivery_id}", response_model=DeliveryOut)
    async def update_delivery(delivery_id: int, req: DeliveryUpdate, user: db.User = Depends(current_user),
                              session: Session = Depends(get_db)):
        """Mettre à jour le statut d'une livraison (+ preuve de livraison)."""
        d = session.get(db.Delivery, delivery_id)
        if d is None or not can_access(user, d.tour):
            raise HTTPException(404, "Livraison introuvable")
        d.status = req.status
        d.completed_at = db.utcnow() if req.status != "pending" else None
        if req.proof is not None:
            d.proof = req.proof.model_dump(exclude_none=True)
        session.commit()
        await state.hub.broadcast(d.tour_id, {"type": "delivery", "id": d.id, "status": d.status})
        return delivery_out(d)

    @app.get("/api/tours/{tour_id}/positions")
    def positions(tour_id: int, limit: int = Query(500, le=5000), user: db.User = Depends(current_user),
                  session: Session = Depends(get_db)):
        get_tour(session, tour_id, user)
        rows = session.scalars(
            select(db.Position).where(db.Position.tour_id == tour_id)
            .order_by(db.Position.recorded_at.desc()).limit(limit)
        ).all()
        return [
            {"lat": p.lat, "lon": p.lon, "speed": p.speed, "heading": p.heading, "at": p.recorded_at.isoformat()}
            for p in reversed(rows)
        ]

    @app.get("/api/tours/{tour_id}/notifications")
    def notifications(tour_id: int, user: db.User = Depends(current_user), session: Session = Depends(get_db)):
        get_tour(session, tour_id, user)
        rows = session.scalars(select(db.Notification).where(db.Notification.tour_id == tour_id)
                               .order_by(db.Notification.created_at)).all()
        return [{"channel": n.channel, "status": n.status, "recipient": n.recipient, "body": n.body,
                 "detail": n.detail, "at": n.created_at.isoformat()} for n in rows]

    # ============================================================ répartition
    def _dispatch_compute(req: DispatchIn, drivers: list[db.User]):
        points = [LatLon(req.start.lat, req.start.lon)] + [LatLon(d.lat, d.lon) for d in req.deliveries]
        start_time = req.start_time or datetime.now().astimezone()
        key = profile_key(req.vehicle, start_time.astimezone(ZoneInfo(settings.timezone)).hour)
        try:
            T, _ = state.engine.table(points, key)
        except RoutingError as exc:
            raise HTTPException(422, str(exc)) from exc
        f = WINTER_FACTORS[req.winter]
        windows: list = [None]
        for d in req.deliveries:
            if d.window_start or d.window_end:
                ws = (d.window_start - start_time).total_seconds() if d.window_start else 0.0
                we = (d.window_end - start_time).total_seconds() if d.window_end else 1e9
                windows.append((max(0.0, ws), we))
            else:
                windows.append(None)
        problem = Problem(
            durations=[[x * f for x in row] for row in T],
            service=[0.0] + [d.service_s for d in req.deliveries],
            windows=windows, priority=[0] + [d.priority for d in req.deliveries],
            return_to_start=req.return_to_start,
        )
        sol = solve_vrp(problem, len(drivers), [(p.lat, p.lon) for p in points], req.method)
        plans = []
        for route in sol.routes:
            if not route:
                plans.append(None)
                continue
            subset = [req.deliveries[i - 1] for i in route]
            plan = run_optimize(req.start, subset, vehicle=req.vehicle, return_to_start=req.return_to_start,
                                start_time=start_time, winter=req.winter, method="input")
            plans.append((subset, plan))
        return sol, plans

    @app.post("/api/dispatch", response_model=DispatchOut, status_code=201)
    async def create_dispatch(req: DispatchIn, user: db.User = Depends(dispatcher), session: Session = Depends(get_db)):
        """Répartir automatiquement les livraisons entre plusieurs livreurs (une tournée chacun)."""
        if len(req.deliveries) > settings.max_deliveries * len(req.driver_ids):
            raise HTTPException(422, "Trop de livraisons pour ce nombre de livreurs")
        drivers = []
        for did in dict.fromkeys(req.driver_ids):
            u = session.get(db.User, did)
            if u is None or not u.active:
                raise HTTPException(404, f"Livreur {did} introuvable")
            drivers.append(u)
        sol, plans = await run_in_threadpool(_dispatch_compute, req, drivers)
        dsp = db.Dispatch(name=req.name, created_by=user.id, method=sol.method, makespan_s=sol.makespan)
        session.add(dsp)
        session.flush()
        tours = []
        for driver, item in zip(drivers, plans):
            if item is None:
                continue
            subset, plan = item
            t = db.Tour(
                name=f"{req.name} — {driver.name}", start_lat=req.start.lat, start_lon=req.start.lon,
                start_label=req.start.label, return_to_start=req.return_to_start, vehicle=req.vehicle,
                user_id=driver.id, created_by=user.id, dispatch_id=dsp.id, status="planned",
            )
            t.deliveries = [db.Delivery(**d.model_dump()) for d in subset]
            session.add(t)
            session.flush()
            plan["delivery_ids"] = [t.deliveries[i].id for i in plan["order"]]
            apply_plan(t, list(t.deliveries), plan)
            tours.append((driver, t))
        session.commit()
        for driver, t in tours:
            await notify_driver(session, driver, "Nouvelle tournée",
                                f"{len(t.deliveries)} livraisons à partir de {req.start.label}",
                                {"tour_id": t.id, "type": "tour_assigned"})
        return DispatchOut(id=dsp.id, name=dsp.name, created_at=dsp.created_at, method=dsp.method,
                           makespan_s=dsp.makespan_s, tours=[tour_out(session, t) for _, t in tours])

    @app.get("/api/dispatch/{dispatch_id}", response_model=DispatchOut)
    def read_dispatch(dispatch_id: int, _: db.User = Depends(dispatcher), session: Session = Depends(get_db)):
        dsp = session.get(db.Dispatch, dispatch_id)
        if dsp is None:
            raise HTTPException(404, "Répartition introuvable")
        tours = session.scalars(select(db.Tour).where(db.Tour.dispatch_id == dispatch_id).order_by(db.Tour.id)).all()
        return DispatchOut(id=dsp.id, name=dsp.name, created_at=dsp.created_at, method=dsp.method,
                           makespan_s=dsp.makespan_s, tours=[tour_out(session, t) for t in tours])

    # ============================================================ circulation
    @app.get("/api/traffic")
    def traffic(_: db.User = Depends(current_user)):
        """Tronçons ralentis (GeoJSON) : niveau moderate / heavy / closed."""
        return state.traffic.geojson()

    @app.post("/api/traffic/reports", status_code=201)
    async def report_traffic(req: TrafficReportIn, user: db.User = Depends(current_user)):
        """Signaler un embouteillage ou une rue fermée (pris en compte au prochain calcul)."""
        inc = state.traffic.report(req.lat, req.lon, req.level, req.radius_m, req.minutes,
                                   req.description or f"Signalé par {user.name}")
        await state.hub.broadcast(ALL_TOURS, {"type": "traffic", "version": state.traffic.version})
        return inc.to_dict()

    @app.delete("/api/traffic/reports/{incident_id}", status_code=204)
    def delete_report(incident_id: str, _: db.User = Depends(current_user)):
        if not state.traffic.remove(incident_id):
            raise HTTPException(404, "Signalement introuvable")

    # ============================================================ WebSockets
    @app.websocket("/ws/tours/{tour_id}")
    async def tour_socket(ws: WebSocket, tour_id: int, token: str | None = None, t: str | None = None):
        """Le livreur envoie sa position en continu ; les abonnés la reçoivent.

        Authentification : ``?token=<JWT>`` (livreur, répartiteur) ou ``?t=<jeton de suivi>``
        (client, lecture seule). Message du livreur :
        ``{"type": "position", "lat": .., "lon": .., "speed": .., "heading": ..}``
        """
        can_write = False
        with state.sessions() as session:
            tour = session.get(db.Tour, tour_id)
            try:
                if tour is None:
                    raise HTTPException(404)
                if t and check_track_token(state.secret, tour_id, t):
                    pass
                else:
                    user = user_from_token(session, token)
                    if not can_access(user, tour):
                        raise HTTPException(404)
                    can_write = True
            except HTTPException:
                await ws.close(code=4401)
                return
        await ws.accept()
        await state.hub.join(tour_id, ws)
        try:
            while True:
                msg = await ws.receive_json()
                if not can_write or msg.get("type") != "position":
                    continue
                lat, lon = float(msg["lat"]), float(msg["lon"])
                with state.sessions() as session:
                    session.add(db.Position(tour_id=tour_id, lat=lat, lon=lon,
                                            speed=msg.get("speed"), heading=msg.get("heading")))
                    session.commit()
                    await check_eta(session, tour_id, lat, lon)
                await state.hub.broadcast(tour_id, msg, exclude=ws)
        except WebSocketDisconnect:
            pass
        finally:
            await state.hub.leave(tour_id, ws)

    @app.websocket("/ws/board")
    async def board_socket(ws: WebSocket, token: str | None = None):
        """Tableau de bord du répartiteur : reçoit les messages de toutes les tournées."""
        with state.sessions() as session:
            try:
                user = user_from_token(session, token)
                if user.role != "dispatcher":
                    raise HTTPException(403)
            except HTTPException:
                await ws.close(code=4403)
                return
        await ws.accept()
        await state.hub.join(ALL_TOURS, ws)
        try:
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            await state.hub.leave(ALL_TOURS, ws)

    async def check_eta(session: Session, tour_id: int, lat: float, lon: float) -> None:
        """Prévient le client (SMS) quand le livreur est à moins de N minutes (au plus 1 calcul / 15 s)."""
        now = time.monotonic()
        if now - state.last_eta_check.get(tour_id, 0) < 15:
            return
        state.last_eta_check[tour_id] = now
        t = session.get(db.Tour, tour_id)
        if t is None:
            return
        pending = sorted((d for d in t.deliveries if d.status == "pending"), key=lambda d: d.optimized_rank or 10**6)
        if not pending or pending[0].notified:
            return
        nxt = pending[0]
        try:
            T, _ = await run_in_threadpool(state.engine.table, [LatLon(lat, lon), LatLon(nxt.lat, nxt.lon)],
                                           profile_key(t.vehicle, datetime.now().hour))
        except RoutingError:
            return
        minutes = T[0][1] / 60
        if minutes <= settings.notify_minutes:
            nxt.notified = True
            session.commit()
            path = f"/#/suivi/{tour_id}?t={track_token(state.secret, tour_id)}"
            res = await state.notifier.customer_eta(tour_id, nxt.id, nxt.phone, max(1, round(minutes)), path)
            record(session, res, Notifier.eta_text(max(1, round(minutes))), nxt.phone,
                   tour_id=tour_id, delivery_id=nxt.id)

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
