"""Schémas d'entrée/sortie de l'API."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

Vehicle = Literal["car", "van", "bike", "foot"]
Winter = Literal["none", "snow", "ice"]
Method = Literal["auto", "held_karp", "heuristic", "ortools", "input"]

WINTER_FACTORS = {"none": 1.0, "snow": 1.25, "ice": 1.5}


class PointIn(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    label: str = "Départ"


class DeliveryIn(BaseModel):
    address: str = ""
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    customer_name: str = ""
    phone: str = ""
    note: str = ""
    window_start: datetime | None = None
    window_end: datetime | None = None
    priority: int = Field(default=0, ge=0, le=2)
    service_s: float = Field(default=180, ge=0, le=3600)


class OptionsIn(BaseModel):
    vehicle: Vehicle = "car"
    return_to_start: bool = False
    start_time: datetime | None = None
    winter: Winter = "none"
    method: Method = "auto"


class OptimizeRequest(BaseModel):
    start: PointIn
    deliveries: list[DeliveryIn] = Field(min_length=1)
    options: OptionsIn = OptionsIn()


class TourCreate(BaseModel):
    name: str = "Tournée"
    driver_id: int | None = None  # répartiteur : assigner à un livreur
    start: PointIn
    deliveries: list[DeliveryIn] = Field(default_factory=list)
    return_to_start: bool = False
    vehicle: Vehicle = "car"


class TourOptimize(BaseModel):
    start_time: datetime | None = None
    winter: Winter = "none"
    method: Method = "auto"


class RerouteRequest(BaseModel):
    lat: float
    lon: float
    winter: Winter = "none"


class ProofIn(BaseModel):
    photo: str | None = None       # data URL (image/jpeg) — à stocker sur S3/Supabase en prod
    signature: str | None = None   # data URL (image/png)
    code: str | None = None


class DeliveryUpdate(BaseModel):
    status: Literal["pending", "delivered", "absent", "skipped"]
    proof: ProofIn | None = None


class DeliveryOut(DeliveryIn):
    id: int
    optimized_rank: int | None = None
    eta: datetime | None = None
    status: str
    proof: dict | None = None
    completed_at: datetime | None = None


class TourOut(BaseModel):
    id: int
    user_id: int | None = None
    driver_name: str | None = None
    dispatch_id: int | None = None
    track_token: str | None = None
    name: str
    created_at: datetime
    start: PointIn
    return_to_start: bool
    vehicle: str
    status: str
    total_distance_m: float | None
    total_duration_s: float | None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    deliveries: list[DeliveryOut]
    plan: dict | None = None


# ------------------------------------------------------------ authentification
Role = Literal["driver", "dispatcher"]


class RegisterIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=3, max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    password: str = Field(min_length=8, max_length=200)
    role: Role = "driver"
    phone: str = ""
    vehicle: Vehicle = "car"


class LoginIn(BaseModel):
    email: str
    password: str


class UserOut(BaseModel):
    id: int
    name: str
    email: str
    role: str
    vehicle: str
    phone: str
    lang: str
    has_push: bool = False


class TokenOut(BaseModel):
    token: str
    user: UserOut


class MePatch(BaseModel):
    name: str | None = None
    vehicle: Vehicle | None = None
    phone: str | None = None
    lang: Literal["fr", "en"] | None = None
    push_token: str | None = Field(default=None, max_length=300)


# ------------------------------------------------------------------ circulation
class TrafficReportIn(BaseModel):
    lat: float
    lon: float
    level: Literal["moderate", "heavy", "closed"] = "heavy"
    radius_m: float = Field(default=120, ge=10, le=2000)
    minutes: float = Field(default=60, ge=1, le=24 * 60)
    description: str = ""


# ------------------------------------------------------------- répartition
class DispatchIn(BaseModel):
    name: str = "Répartition"
    start: PointIn
    deliveries: list[DeliveryIn] = Field(min_length=1)
    driver_ids: list[int] = Field(min_length=1)
    return_to_start: bool = False
    vehicle: Vehicle = "car"
    start_time: datetime | None = None
    winter: Winter = "none"
    method: Literal["auto", "ortools", "sweep"] = "auto"


class DispatchOut(BaseModel):
    id: int
    name: str
    created_at: datetime
    method: str
    makespan_s: float | None
    tours: list[TourOut]
