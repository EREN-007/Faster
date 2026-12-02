// Véhicule 3D animé rendu avec Three.js dans une couche personnalisée MapLibre.
import * as THREE from "three";
import maplibregl, { type CustomLayerInterface, type CustomRenderMethodInput, type Map as MlMap } from "maplibre-gl";
import type { Vehicle } from "../api";

type Pose = { lng: number; lat: number; bearing: number };

function buildCar(kind: Vehicle): THREE.Group {
  const g = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: 0xe9eef4, metalness: 0.55, roughness: 0.28 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x0d1520, metalness: 0.9, roughness: 0.1 });
  const tire = new THREE.MeshStandardMaterial({ color: 0x111317, roughness: 0.9 });
  const light = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const tail = new THREE.MeshBasicMaterial({ color: 0xff3347 });

  // Dimensions en mètres. L'avant du véhicule pointe vers -Z.
  const dims = kind === "van" ? { w: 2.0, l: 5.6, h: 1.55, cab: 1.05, cabL: 0.92 }
    : kind === "bike" ? { w: 0.6, l: 1.8, h: 0.5, cab: 0.9, cabL: 0.3 }
    : kind === "foot" ? { w: 0.6, l: 0.6, h: 1.0, cab: 0.7, cabL: 1 }
    : { w: 1.9, l: 4.7, h: 0.75, cab: 0.65, cabL: 0.5 };

  if (kind === "bike" || kind === "foot") {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, dims.h + dims.cab, 16), paint);
    body.position.y = (dims.h + dims.cab) / 2;
    g.add(body);
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.45, 0.8, 16), new THREE.MeshBasicMaterial({ color: 0x2f8cff }));
    head.rotation.x = -Math.PI / 2;
    head.position.set(0, 0.3, -0.7);
    g.add(head);
  } else {
    const body = new THREE.Mesh(new THREE.BoxGeometry(dims.w, dims.h, dims.l), paint);
    body.position.y = 0.35 + dims.h / 2;
    g.add(body);
    const hood = new THREE.Mesh(new THREE.BoxGeometry(dims.w * 0.98, 0.12, dims.l * 0.22), paint);
    hood.position.set(0, 0.35 + dims.h, -dims.l * 0.36);
    hood.rotation.x = 0.12;
    g.add(hood);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(dims.w * 0.86, dims.cab, dims.l * dims.cabL), glass);
    cabin.position.set(0, 0.35 + dims.h + dims.cab / 2, kind === "van" ? dims.l * 0.03 : dims.l * 0.05);
    g.add(cabin);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(dims.w * 0.8, 0.06, dims.l * dims.cabL * 0.9), paint);
    roof.position.set(0, 0.35 + dims.h + dims.cab + 0.03, cabin.position.z);
    g.add(roof);
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 20);
    wheelGeo.rotateZ(Math.PI / 2);
    for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const w = new THREE.Mesh(wheelGeo, tire);
      w.position.set((x * dims.w) / 2, 0.36, (z * dims.l) / 2 * 0.68);
      g.add(w);
    }
    for (const x of [-1, 1]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.1, 0.05), light);
      hl.position.set((x * dims.w) / 3, 0.35 + dims.h * 0.75, -dims.l / 2 - 0.02);
      g.add(hl);
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.1, 0.05), tail);
      tl.position.set((x * dims.w) / 3, 0.35 + dims.h * 0.75, dims.l / 2 + 0.02);
      g.add(tl);
    }
  }
  return g;
}

export class VehicleLayer implements CustomLayerInterface {
  id = "vehicle-3d";
  type = "custom" as const;
  renderingMode = "3d" as const;

  private map!: MlMap;
  private renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private car: THREE.Group | null = null;
  private halo!: THREE.Mesh;
  private beam!: THREE.Mesh;
  private pose: Pose | null = null;
  private kind: Vehicle = "car";
  private night = true;
  private scaleBoost = 1;

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;

    this.scene.add(new THREE.AmbientLight(0xbfd4ff, 1.3));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(30, 80, 40);
    this.scene.add(sun);
    const rim = new THREE.DirectionalLight(0x2f8cff, 1.4);
    rim.position.set(-40, 20, -60);
    this.scene.add(rim);

    // Léger halo bleu au sol.
    this.halo = new THREE.Mesh(
      new THREE.CircleGeometry(4.2, 48),
      new THREE.MeshBasicMaterial({ color: 0x2f8cff, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.halo.rotation.x = -Math.PI / 2;
    this.halo.position.y = 0.05;
    this.scene.add(this.halo);

    // Faisceau des phares (visible la nuit).
    const beamGeo = new THREE.PlaneGeometry(5, 18);
    beamGeo.translate(0, 9 + 2.4, 0); // devant le véhicule (vers -Z après rotation)
    this.beam = new THREE.Mesh(
      beamGeo,
      new THREE.MeshBasicMaterial({ color: 0xfff6d6, transparent: true, opacity: 0.13, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.beam.rotation.x = -Math.PI / 2;
    this.beam.position.y = 0.06;
    this.scene.add(this.beam);

    this.setKind(this.kind);
  }

  setKind(kind: Vehicle): void {
    this.kind = kind;
    if (!this.renderer) return;
    if (this.car) this.scene.remove(this.car);
    this.car = buildCar(kind);
    this.scene.add(this.car);
    this.map?.triggerRepaint();
  }

  setNight(night: boolean): void {
    this.night = night;
  }

  /** Grossit le modèle quand on dézoome, pour qu'il reste visible. */
  setScaleBoost(b: number): void {
    this.scaleBoost = b;
  }

  setPose(p: Pose | null): void {
    this.pose = p;
    this.map?.triggerRepaint();
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput): void {
    if (!this.pose || !this.car) return;
    const mc = maplibregl.MercatorCoordinate.fromLngLat([this.pose.lng, this.pose.lat], 0);
    const s = mc.meterInMercatorCoordinateUnits() * this.scaleBoost;
    const rotX = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    const rotY = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(0, 1, 0), (-this.pose.bearing * Math.PI) / 180);
    const l = new THREE.Matrix4()
      .makeTranslation(mc.x, mc.y, mc.z)
      .scale(new THREE.Vector3(s, -s, s))
      .multiply(rotX)
      .multiply(rotY);
    const m = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
    this.camera.projectionMatrix = m.multiply(l);

    const t = performance.now() / 1000;
    (this.halo.material as THREE.MeshBasicMaterial).opacity = 0.25 + 0.12 * Math.sin(t * 2.4);
    this.beam.visible = this.night && this.kind !== "foot" && this.kind !== "bike";

    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
    this.map.triggerRepaint();
  }
}
