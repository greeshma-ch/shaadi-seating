import { Html, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { FloorPlanSvg } from "../map/FloorPlanSvg";
import { VENUE_FIXTURES } from "../map/venueFixtures";
import type { AddedUnit, MoveDetail, Rule, Table, Unit } from "../planner/types";
import {
  distanceToMandap,
  formatWheelchairSpots,
  nearestHeater,
  rulesAffectingTable,
  seatPosition,
} from "./hallMath";

export interface Hall3DViewProps {
  tables: Table[];
  units: Unit[];
  rules: Rule[];
  assignments: Array<[string, string]>;
  selectedTableId: string | null;
  onSelectTable: (tableId: string) => void;
  movedDetails?: MoveDetail[];
  addedUnits?: AddedUnit[];
  onFallbackTo2D: () => void;
}

function isWebGLAvailable(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext("webgl2") || canvas.getContext("webgl"))
    );
  } catch {
    return false;
  }
}

class CanvasErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

/** Champagne (available), blush (filling), terracotta (full). */
function tableFillColor(used: number, capacity: number, dimmed: boolean): string {
  if (dimmed) return "#6E555E";
  const ratio = used / Math.max(1, capacity);
  if (ratio >= 0.95) return "#B8533C"; // terracotta (full)
  if (ratio >= 0.6) return "#E8A8B4";  // blush (filling)
  return "#F3E1C0";                    // champagne (available)
}

function InstancedChairs({ tables, sideFilter }: { tables: Table[]; sideFilter: string }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const totalChairs = useMemo(
    () => tables.reduce((sum, t) => sum + t.capacity, 0),
    [tables]
  );

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let idx = 0;
    for (const t of tables) {
      const dimmed = sideFilter !== "all" && t.side !== sideFilter;
      color.set(dimmed ? "#59444B" : "#C9A882");
      for (let s = 0; s < t.capacity; s++) {
        const pos = seatPosition(t, s);
        dummy.position.set(pos.x, 0.25, pos.z);
        dummy.lookAt(t.x, 0.25, t.y);
        dummy.updateMatrix();
        mesh.setMatrixAt(idx, dummy.matrix);
        mesh.setColorAt(idx, color);
        idx++;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [tables, sideFilter]);

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, totalChairs]}>
      <boxGeometry args={[0.34, 0.45, 0.34]} />
      <meshStandardMaterial />
    </instancedMesh>
  );
}

function MandapMesh() {
  const { x, y, width, depth } = VENUE_FIXTURES.mandap;
  const pillarOffsets: Array<[number, number]> = [
    [-width / 2 + 0.8, -depth / 2 + 0.5],
    [width / 2 - 0.8, -depth / 2 + 0.5],
    [-width / 2 + 0.8, depth / 2 - 0.5],
    [width / 2 - 0.8, depth / 2 - 0.5],
  ];

  return (
    <group position={[x, 0, y]}>
      {/* Warm point lights making the mandap the brightest focal point */}
      <pointLight position={[0, 3.0, 0]} color="#FFE3B3" intensity={18} distance={26} />
      <pointLight position={[-4.5, 2.5, 1.2]} color="#FFD194" intensity={8} distance={14} />
      <pointLight position={[4.5, 2.5, 1.2]} color="#FFD194" intensity={8} distance={14} />

      {/* Ivory & champagne raised platform */}
      <mesh position={[0, 0.25, 0]}>
        <boxGeometry args={[width, 0.5, depth]} />
        <meshStandardMaterial color="#FFF6E8" emissive="#F4E4C8" emissiveIntensity={0.35} />
      </mesh>

      {/* Gold-trimmed pillars with marigold & leafy greenery garlands */}
      {pillarOffsets.map(([px, pz], i) => (
        <group key={i} position={[px, 2.1, pz]}>
          <mesh>
            <cylinderGeometry args={[0.2, 0.24, 3.2, 10]} />
            <meshStandardMaterial color="#F4E4C8" emissive="#D4AF37" emissiveIntensity={0.2} />
          </mesh>
          {/* Gold capital trim */}
          <mesh position={[0, 1.5, 0]}>
            <cylinderGeometry args={[0.28, 0.22, 0.2, 10]} />
            <meshStandardMaterial color="#D4AF37" emissive="#D4AF37" emissiveIntensity={0.35} />
          </mesh>
          {/* Marigold garland */}
          <mesh position={[0, 1.05, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.32, 0.08, 6, 12]} />
            <meshStandardMaterial color="#F29F24" emissive="#F29F24" emissiveIntensity={0.25} />
          </mesh>
          {/* Leafy greenery garland */}
          <mesh position={[0, 0.72, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.3, 0.07, 6, 12]} />
            <meshStandardMaterial color="#4A7C44" />
          </mesh>
        </group>
      ))}

      {/* Ivory canopy */}
      <mesh position={[0, 3.8, 0]}>
        <boxGeometry args={[width + 0.4, 0.22, depth + 0.4]} />
        <meshStandardMaterial color="#FFF6E8" emissive="#FFE3B3" emissiveIntensity={0.3} />
      </mesh>

      {/* Front marigold & leaf swags */}
      <mesh position={[0, 3.52, depth / 2]}>
        <torusGeometry args={[1.5, 0.1, 6, 16, Math.PI]} />
        <meshStandardMaterial color="#F29F24" emissive="#F29F24" emissiveIntensity={0.25} />
      </mesh>
      <mesh position={[-3.2, 3.55, depth / 2]}>
        <torusGeometry args={[1.1, 0.08, 6, 12, Math.PI]} />
        <meshStandardMaterial color="#4A7C44" />
      </mesh>
      <mesh position={[3.2, 3.55, depth / 2]}>
        <torusGeometry args={[1.1, 0.08, 6, 12, Math.PI]} />
        <meshStandardMaterial color="#4A7C44" />
      </mesh>

      <Html position={[0, 4.5, 0]} center distanceFactor={28}>
        <div className="whitespace-nowrap rounded-full border border-[#D4AF37] bg-[#FFF6E8]/95 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-[#4A1C2C] shadow">
          MANDAP
        </div>
      </Html>
    </group>
  );
}

function CameraRig({
  seatMode,
  bridesWalk,
  onWalkEnd,
  selectedTable,
  seatIndex,
  prefersReducedMotion,
  onPerfSample,
}: {
  seatMode: boolean;
  bridesWalk: boolean;
  onWalkEnd: () => void;
  selectedTable: Table | null;
  seatIndex: number;
  prefersReducedMotion: boolean;
  onPerfSample: (fps: number, triangles: number) => void;
}) {
  const { camera, gl } = useThree();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const controlsRef = useRef<any>(null);
  const mandapX = VENUE_FIXTURES.mandap.x;
  const mandapZ = VENUE_FIXTURES.mandap.y;
  const desiredPos = useRef(new THREE.Vector3(mandapX, 8.5, 53));
  const desiredTarget = useRef(new THREE.Vector3(mandapX, 1.5, 4));
  const transitioning = useRef(false);
  const walkElapsed = useRef(0);
  const frames = useRef(0);
  const lastSample = useRef(performance.now());

  useEffect(() => {
    if (bridesWalk) {
      walkElapsed.current = 0;
      transitioning.current = false;
      if (prefersReducedMotion) {
        camera.position.set(mandapX, 1.65, 2.0);
        if (controlsRef.current) {
          controlsRef.current.target.set(mandapX, 2.0, mandapZ);
          controlsRef.current.update();
        }
        onWalkEnd();
      }
      return;
    }
    if (seatMode && selectedTable) {
      const seat = seatPosition(selectedTable, seatIndex);
      const dx = mandapX - seat.x;
      const dz = mandapZ - seat.z;
      const len = Math.max(0.1, Math.hypot(dx, dz));
      desiredPos.current.set(seat.x, seat.y, seat.z);
      desiredTarget.current.set(seat.x + (dx / len) * 2.0, 1.15, seat.z + (dz / len) * 2.0);
    } else {
      // Opening view: looking down the central aisle from the entrance toward the mandap
      desiredPos.current.set(mandapX, 8.5, 53);
      desiredTarget.current.set(mandapX, 1.5, 6);
    }
    transitioning.current = true;
  }, [seatMode, bridesWalk, selectedTable, seatIndex, prefersReducedMotion, mandapX, mandapZ, camera, onWalkEnd]);

  useFrame((_, delta) => {
    frames.current += 1;
    const now = performance.now();
    if (now - lastSample.current >= 600) {
      const fps = Math.round((frames.current * 1000) / (now - lastSample.current));
      onPerfSample(fps, gl.info.render.triangles);
      frames.current = 0;
      lastSample.current = now;
    }

    const ctrl = controlsRef.current;
    if (!ctrl) return;

    if (bridesWalk && !prefersReducedMotion) {
      const WALK_DURATION = 11.0; // smooth 10-12 s glide
      walkElapsed.current += delta;
      const u = Math.min(1, walkElapsed.current / WALK_DURATION);
      const eased = u * u * (3 - 2 * u); // smoothstep ease in/out
      const z = 45.5 + (0.8 - 45.5) * eased;
      camera.position.set(mandapX, 1.65, z);
      ctrl.target.set(mandapX, 2.0, mandapZ);
      if (u >= 1) {
        onWalkEnd();
      }
      ctrl.update();
      return;
    }

    if (transitioning.current) {
      const alpha = prefersReducedMotion ? 1 : Math.min(1, delta * 5);
      camera.position.lerp(desiredPos.current, alpha);
      ctrl.target.lerp(desiredTarget.current, alpha);
      if (camera.position.distanceTo(desiredPos.current) < 0.05) {
        camera.position.copy(desiredPos.current);
        ctrl.target.copy(desiredTarget.current);
        transitioning.current = false;
      }
    }
    camera.position.y = Math.max(0.6, Math.min(34, camera.position.y));
    ctrl.update();
  });

  return (
    <OrbitControls
      ref={controlsRef}
      enableDamping={!prefersReducedMotion}
      dampingFactor={0.08}
      autoRotate={!seatMode && !bridesWalk && !prefersReducedMotion}
      autoRotateSpeed={0.35}
      maxPolarAngle={seatMode ? Math.PI * 0.82 : Math.PI / 2 - 0.04}
      minDistance={seatMode ? 0.5 : 8}
      maxDistance={seatMode ? 4 : 58}
    />
  );
}

export default function Hall3DView({
  tables,
  units,
  rules,
  assignments,
  selectedTableId,
  onSelectTable,
  movedDetails = [],
  addedUnits = [],
}: Hall3DViewProps) {
  const [seatMode, setSeatMode] = useState(false);
  const [bridesWalk, setBridesWalk] = useState(false);
  const [seatIndex, setSeatIndex] = useState(0);
  const [sideFilter, setSideFilter] = useState<"all" | "bride" | "groom">("all");
  const [perf, setPerf] = useState<{ fps: number; triangles: number }>({ fps: 0, triangles: 0 });
  const webglOk = useMemo(() => isWebGLAvailable(), []);

  const prefersReducedMotion = useMemo(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }, []);

  const unitMap = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const seatsByTable = useMemo(() => {
    const m = new Map<string, number>();
    for (const [uid, tid] of assignments) {
      const u = unitMap.get(uid);
      if (u) m.set(tid, (m.get(tid) ?? 0) + u.size);
    }
    return m;
  }, [assignments, unitMap]);

  const highlightBadges = useMemo(() => {
    const map = new Map<string, { kind: "added" | "from" | "to"; labels: string[] }>();
    for (const a of addedUnits) {
      map.set(a.toTable, { kind: "added", labels: [`NEW: ${a.label}`] });
    }
    for (const m of movedDetails) {
      const prevFrom = map.get(m.fromTable);
      map.set(m.fromTable, {
        kind: "from",
        labels: [...(prevFrom?.labels ?? []), `FROM: ${m.label}`],
      });
      const prevTo = map.get(m.toTable);
      map.set(m.toTable, {
        kind: "to",
        labels: [...(prevTo?.labels ?? []), `TO: ${m.label}`],
      });
    }
    return map;
  }, [addedUnits, movedDetails]);

  const selectedTable = tables.find((t) => t.id === selectedTableId) ?? tables[0] ?? null;
  const selectedUnits = selectedTable
    ? assignments
        .filter(([, tid]) => tid === selectedTable.id)
        .map(([uid]) => unitMap.get(uid))
        .filter((u): u is Unit => Boolean(u))
    : [];
  const selectedSeatsUsed = selectedUnits.reduce((s, u) => s + u.size, 0);
  const mandapDist = selectedTable ? distanceToMandap(selectedTable) : 0;
  const heaterInfo = selectedTable ? nearestHeater(selectedTable) : null;
  const tableRules = selectedTable
    ? rulesAffectingTable(selectedTable.id, rules, assignments, units)
    : [];

  const movedFromSet = useMemo(() => new Set(movedDetails.map((m) => m.fromTable)), [movedDetails]);
  const movedToSet = useMemo(() => new Set(movedDetails.map((m) => m.toTable)), [movedDetails]);

  const fallbackView = (
    <div className="space-y-3">
      <div
        role="status"
        className="rounded-xl border border-[#C96B00] bg-[#FFF5E6] px-4 py-3 text-sm text-[#5C162E]"
      >
        3D hall view is unavailable because WebGL is disabled or unsupported on this browser. Showing the 2D floor plan instead.
      </div>
      <FloorPlanSvg
        tables={tables}
        units={units}
        assignments={assignments}
        selectedTableId={selectedTable?.id ?? null}
        onSelectTable={onSelectTable}
        movedFromTableIds={movedFromSet}
        movedToTableIds={movedToSet}
      />
    </div>
  );

  if (!webglOk) {
    return fallbackView;
  }

  function handleSelectTableAndFly(tableId: string) {
    setBridesWalk(false);
    onSelectTable(tableId);
    setSeatIndex(0);
    setSeatMode(true);
  }

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {(["all", "bride", "groom"] as const).map((side) => (
            <button
              key={side}
              type="button"
              onClick={() => setSideFilter(side)}
              className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold capitalize ${
                sideFilter === side
                  ? "bg-[#5C162E] text-[#FAF5EE]"
                  : "border border-[#D4BFA8] bg-[#FFFBF5] text-[#5C162E]"
              }`}
            >
              {side === "all" ? "All sides" : `${side} side`}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSeatMode(false);
              setBridesWalk(true);
            }}
            disabled={bridesWalk}
            className="min-h-[44px] rounded-lg border border-[#D4AF37] bg-[#FFF6E8] px-4 text-xs font-semibold text-[#5C162E] disabled:opacity-60"
          >
            {bridesWalk ? "Walking aisle…" : "Bride's walk"}
          </button>
          {(seatMode || bridesWalk) && (
            <button
              type="button"
              onClick={() => {
                setBridesWalk(false);
                setSeatMode(false);
              }}
              className="min-h-[44px] rounded-lg bg-[#D4AF37] px-4 text-xs font-semibold text-[#24101C]"
            >
              Back to hall
            </button>
          )}
        </div>
      </div>

      {/* Main 3D Canvas + Side Panel */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="relative h-[340px] w-full overflow-hidden rounded-2xl border border-[#E2D0BA] bg-[#24101C] sm:h-[420px] lg:col-span-2">
          <CanvasErrorBoundary fallback={fallbackView}>
            <Canvas
              dpr={[1, 1.5]}
              shadows={false}
              camera={{ position: [VENUE_FIXTURES.mandap.x, 8.5, 53], fov: 50, near: 0.2, far: 120 }}
            >
              <color attach="background" args={["#24101C"]} />
              <ambientLight intensity={0.45} color="#FFD9C0" />
              <directionalLight position={[10, 24, 22]} intensity={0.55} color="#FFE7CC" />

              {/* Warm dusk hall floor (4x11 portrait hall) */}
              <mesh position={[10.5, 0, 22]} rotation={[-Math.PI / 2, 0, 0]}>
                <planeGeometry args={[28, 58]} />
                <meshStandardMaterial color="#3B232D" />
              </mesh>

              {/* Lighter aisle runners from shared venueFixtures */}
              {VENUE_FIXTURES.aisles.map((a) => (
                <mesh
                  key={a.id}
                  position={[(a.xMin + a.xMax) / 2, 0.015, (a.yMin + a.yMax) / 2]}
                  rotation={[-Math.PI / 2, 0, 0]}
                >
                  <planeGeometry args={[a.xMax - a.xMin, a.yMax - a.yMin]} />
                  <meshStandardMaterial color="#EFE2D0" />
                </mesh>
              ))}

              <MandapMesh />

              {/* Floating Bride / Groom side labels */}
              <Html position={[5.0, 2.4, 21.0]} center distanceFactor={32}>
                <div className="whitespace-nowrap rounded-full bg-[#4A1C2C]/90 px-2 py-0.5 text-[10px] font-semibold text-[#F3E1C0]">
                  Bride side
                </div>
              </Html>
              <Html position={[16.0, 2.4, 21.0]} center distanceFactor={32}>
                <div className="whitespace-nowrap rounded-full bg-[#4A1C2C]/90 px-2 py-0.5 text-[10px] font-semibold text-[#F3E1C0]">
                  Groom side
                </div>
              </Html>

              {/* Doors */}
              {VENUE_FIXTURES.doors.map((d) => (
                <group key={d.id} position={[d.x, 1.2, d.y]}>
                  <mesh>
                    <boxGeometry args={[1.6, 2.4, 0.35]} />
                    <meshStandardMaterial color="#5C162E" />
                  </mesh>
                  <Html position={[0, 1.7, 0]} center distanceFactor={28}>
                    <div className="whitespace-nowrap rounded bg-[#24101C]/90 px-1.5 py-0.5 text-[9px] font-semibold text-[#F3E1C0]">
                      Door
                    </div>
                  </Html>
                </group>
              ))}

              {/* Heaters as glowing warm cones */}
              {VENUE_FIXTURES.heaters.map((h) => (
                <group key={h.id} position={[h.x, 0.9, h.y]}>
                  <pointLight position={[0, 0.8, 0]} color="#FF9E44" intensity={4} distance={10} />
                  <mesh>
                    <coneGeometry args={[0.45, 1.8, 10]} />
                    <meshStandardMaterial color="#E07A22" emissive="#FF9436" emissiveIntensity={0.85} />
                  </mesh>
                </group>
              ))}

              {/* Instanced chairs */}
              <InstancedChairs tables={tables} sideFilter={sideFilter} />

              {/* Tables + seat counts + gold selection lift + moved/added highlights */}
              {tables.map((t) => {
                const used = seatsByTable.get(t.id) ?? 0;
                const dimmed = sideFilter !== "all" && t.side !== sideFilter;
                const color = tableFillColor(used, t.capacity, dimmed);
                const isSelected = t.id === selectedTable?.id;
                const badge = highlightBadges.get(t.id);
                const liftY = isSelected ? 0.14 : 0;

                return (
                  <group key={t.id} position={[t.x, liftY, t.y]}>
                    <mesh
                      position={[0, 0.55, 0]}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectTableAndFly(t.id);
                      }}
                    >
                      <cylinderGeometry args={[0.85, 0.85, 0.55, 16]} />
                      <meshStandardMaterial color={color} />
                    </mesh>

                    {isSelected && (
                      <mesh position={[0, 0.06, 0]} rotation={[-Math.PI / 2, 0, 0]}>
                        <ringGeometry args={[1.05, 1.28, 20]} />
                        <meshBasicMaterial color="#D4AF37" />
                      </mesh>
                    )}

                    {/* Seats used / capacity label on selected or highlighted tables, or compact count */}
                    {(isSelected || !seatMode) && (
                      <Html position={[0, 1.05, 0]} center distanceFactor={24}>
                        <button
                          type="button"
                          onClick={() => handleSelectTableAndFly(t.id)}
                          className={`whitespace-nowrap rounded px-1 py-0.5 text-[8px] font-bold leading-none shadow ${
                            isSelected
                              ? "bg-[#D4AF37] text-[#24101C]"
                              : "bg-[#24101C]/80 text-[#F3E1C0]"
                          }`}
                        >
                          {t.id} {used}/{t.capacity}
                          {t.wheelchair_spots > 0 ? " ♿" : ""}
                          {t.draught ? " 〰" : ""}
                        </button>
                      </Html>
                    )}

                    {badge && (
                      <group>
                        <mesh position={[0, 0.08, 0]} rotation={[-Math.PI / 2, 0, 0]}>
                          <ringGeometry args={[1.3, 1.55, 20]} />
                          <meshBasicMaterial
                            color={
                              badge.kind === "from"
                                ? "#C96B00"
                                : badge.kind === "to"
                                ? "#1D6B3A"
                                : "#D4AF37"
                            }
                          />
                        </mesh>
                        <Html position={[0, 1.85, 0]} center distanceFactor={18}>
                          <div className="whitespace-nowrap rounded bg-[#24101C]/95 px-1.5 py-0.5 text-[10px] font-semibold text-[#FFF6E8] shadow">
                            {badge.labels.join(" · ")}
                          </div>
                        </Html>
                      </group>
                    )}

                    {t.draught && (
                      <mesh position={[0, 1.15, 0]}>
                        <boxGeometry args={[1.3, 0.06, 0.08]} />
                        <meshBasicMaterial color="#9EC5E8" transparent opacity={0.55} />
                      </mesh>
                    )}
                  </group>
                );
              })}

              <CameraRig
                seatMode={seatMode}
                bridesWalk={bridesWalk}
                onWalkEnd={() => setBridesWalk(false)}
                selectedTable={selectedTable}
                seatIndex={seatIndex}
                prefersReducedMotion={prefersReducedMotion}
                onPerfSample={(fps, triangles) => setPerf({ fps, triangles })}
              />
            </Canvas>
          </CanvasErrorBoundary>

          {/* Subtle HUD */}
          <div className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-[#24101C]/85 px-2 py-1 text-[10px] text-[#F3E1C0]">
            {seatMode ? `Seat ${seatIndex + 1} · Drag to look 360°` : "Tap any table to sit"} ·{" "}
            {perf.triangles.toLocaleString()} tris · {perf.fps} fps
          </div>
        </div>

        {/* Accessible Side Panel + Chair Picker + As Seen From Here */}
        <aside className="space-y-3 rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-4 shadow-sm">
          {/* Text-only table selector (accessible without canvas) */}
          <label className="flex flex-col gap-1 text-xs font-semibold text-[#5C162E]">
            Jump to table (accessible list)
            <select
              value={selectedTable?.id ?? ""}
              onChange={(e) => handleSelectTableAndFly(e.target.value)}
              className="min-h-[44px] rounded-lg border border-[#D4BFA8] bg-white px-3 text-sm text-[#2E131B]"
            >
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} ({seatsByTable.get(t.id) ?? 0}/{t.capacity} seats
                  {t.wheelchair_spots > 0 ? ", ♿" : ""}
                  {t.draught ? ", draughty" : ""})
                </option>
              ))}
            </select>
          </label>

          {selectedTable && (
            <>
              <div className="border-t border-[#EFE2D0] pt-3">
                <h3 className="font-serif text-base font-bold text-[#5C162E]">
                  Table {selectedTable.id}
                </h3>
                <p className="text-xs text-[#6E4942]">
                  {selectedSeatsUsed} / {selectedTable.capacity} seats · {selectedTable.side} side ·
                  warmth {selectedTable.warmth}/2 · {formatWheelchairSpots(selectedTable)}
                </p>
              </div>

              {seatMode && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-[#5C162E]">Chair view</p>
                  <div className="flex flex-wrap gap-1.5">
                    {Array.from({ length: selectedTable.capacity }, (_, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setSeatIndex(i)}
                        className={`min-h-[44px] min-w-[44px] rounded-lg px-2 text-xs font-semibold ${
                          seatIndex === i
                            ? "bg-[#5C162E] text-[#FAF5EE]"
                            : "border border-[#D4BFA8] bg-white text-[#5C162E]"
                        }`}
                      >
                        S{i + 1}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* As seen from here (venue fixtures) */}
              <div className="rounded-xl border border-[#EFE2D0] bg-[#FAF5EE] p-3 text-xs space-y-1">
                <p className="font-semibold text-[#5C162E]">As seen from here</p>
                <p>Mandap (venue fixture): {mandapDist} m</p>
                {heaterInfo && (
                  <p>
                    Nearest heater (venue fixture): {heaterInfo.distanceM} m ({heaterInfo.heater.label})
                  </p>
                )}
                <p>Draught: {selectedTable.draught ? "Yes" : "No"}</p>
                <p>{formatWheelchairSpots(selectedTable)}</p>
              </div>

              {/* Families (names & sizes only, no guest codes) */}
              <div className="space-y-1">
                <p className="text-xs font-semibold text-[#5C162E]">Seated families</p>
                {selectedUnits.length === 0 ? (
                  <p className="text-xs text-[#6E4942]">No families assigned.</p>
                ) : (
                  <ul className="space-y-1 text-xs text-[#2E131B]">
                    {selectedUnits.map((u) => (
                      <li key={u.id} className="flex items-center justify-between gap-2">
                        <span>
                          {u.label} ({u.size})
                        </span>
                        {u.id.startsWith("U_FILL_") && (
                          <span className="rounded bg-[#EFE2D0] px-1.5 py-0.5 text-[10px] font-medium text-[#5C162E]">
                            Demo filler
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {tableRules.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-[#5C162E]">Rules at this table</p>
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-[#4A2C2A]">
                    {tableRules.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
