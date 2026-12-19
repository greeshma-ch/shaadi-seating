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

function tableFillColor(used: number, capacity: number, dimmed: boolean): string {
  if (dimmed) return "#D8CEC4";
  if (used === 0) return "#FAF5EE";
  const ratio = used / Math.max(1, capacity);
  if (ratio >= 0.95) return "#5C162E";
  if (ratio >= 0.6) return "#E6A93B";
  return "#F6DFB2";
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
      color.set(dimmed ? "#C8BEB4" : "#8A5A44");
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
      {/* Raised stage */}
      <mesh position={[0, 0.25, 0]}>
        <boxGeometry args={[width, 0.5, depth]} />
        <meshStandardMaterial color="#5C162E" />
      </mesh>
      {/* 4 pillars + marigold garlands */}
      {pillarOffsets.map(([px, pz], i) => (
        <group key={i} position={[px, 2.1, pz]}>
          <mesh>
            <cylinderGeometry args={[0.2, 0.24, 3.2, 10]} />
            <meshStandardMaterial color="#E09F3E" />
          </mesh>
          <mesh position={[0, 1.1, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.32, 0.09, 6, 12]} />
            <meshStandardMaterial color="#F28C28" />
          </mesh>
        </group>
      ))}
      {/* Canopy */}
      <mesh position={[0, 3.8, 0]}>
        <boxGeometry args={[width + 0.4, 0.22, depth + 0.4]} />
        <meshStandardMaterial color="#7A1D3D" />
      </mesh>
      {/* Front marigold garland */}
      <mesh position={[0, 3.55, depth / 2]}>
        <torusGeometry args={[1.4, 0.1, 6, 16, Math.PI]} />
        <meshStandardMaterial color="#F4A62A" />
      </mesh>
    </group>
  );
}

function CameraRig({
  seatMode,
  selectedTable,
  seatIndex,
  prefersReducedMotion,
  onPerfSample,
}: {
  seatMode: boolean;
  selectedTable: Table | null;
  seatIndex: number;
  prefersReducedMotion: boolean;
  onPerfSample: (fps: number, triangles: number) => void;
}) {
  const { camera, gl } = useThree();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const controlsRef = useRef<any>(null);
  const desiredPos = useRef(new THREE.Vector3(22, 18, 28));
  const desiredTarget = useRef(new THREE.Vector3(22, 0.6, 7));
  const transitioning = useRef(false);
  const frames = useRef(0);
  const lastSample = useRef(performance.now());

  useEffect(() => {
    if (seatMode && selectedTable) {
      const seat = seatPosition(selectedTable, seatIndex);
      const mandap = VENUE_FIXTURES.mandap;
      const dx = mandap.x - seat.x;
      const dz = mandap.y - seat.z;
      const len = Math.max(0.1, Math.hypot(dx, dz));
      desiredPos.current.set(seat.x, seat.y, seat.z);
      // Put OrbitControls target 2m in front of the seat toward the mandap so drag looks 360°
      desiredTarget.current.set(seat.x + (dx / len) * 2.0, 1.15, seat.z + (dz / len) * 2.0);
    } else {
      desiredPos.current.set(22, 17, 27);
      desiredTarget.current.set(VENUE_FIXTURES.mandap.x, 0.8, 7.0);
    }
    transitioning.current = true;
  }, [seatMode, selectedTable, seatIndex]);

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
    ctrl.update();
  });

  return (
    <OrbitControls
      ref={controlsRef}
      enableDamping={!prefersReducedMotion}
      autoRotate={!seatMode && !prefersReducedMotion}
      autoRotateSpeed={0.45}
      maxPolarAngle={seatMode ? Math.PI * 0.85 : Math.PI / 2 - 0.05}
      minDistance={seatMode ? 0.5 : 8}
      maxDistance={seatMode ? 4 : 55}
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
  onFallbackTo2D,
}: Hall3DViewProps) {
  const [seatMode, setSeatMode] = useState(false);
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
    onSelectTable(tableId);
    setSeatIndex(0);
    setSeatMode(true);
  }

  return (
    <div className="space-y-4">
      {/* Controls bar */}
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
          {seatMode && (
            <button
              type="button"
              onClick={() => setSeatMode(false)}
              className="min-h-[44px] rounded-lg bg-[#D99B26] px-4 text-xs font-semibold text-[#2D1606]"
            >
              Back to hall
            </button>
          )}
          <button
            type="button"
            onClick={onFallbackTo2D}
            className="min-h-[44px] rounded-lg border border-[#8A5A44]/40 bg-[#FFFBF5] px-3 text-xs font-semibold text-[#5C162E]"
          >
            2D Map
          </button>
        </div>
      </div>

      {/* Main 3D Canvas + Side Panel */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="relative h-[340px] w-full overflow-hidden rounded-2xl border border-[#E2D0BA] bg-[#2B0B16] sm:h-[420px] lg:col-span-2">
          <CanvasErrorBoundary fallback={fallbackView}>
            <Canvas
              dpr={[1, 1.5]}
              shadows={false}
              camera={{ position: [22, 17, 27], fov: 50, near: 0.2, far: 120 }}
            >
              <color attach="background" args={["#2B0B16"]} />
              <ambientLight intensity={0.75} />
              <directionalLight position={[15, 25, 10]} intensity={0.9} />

              {/* Hall floor */}
              <mesh position={[22, 0, 8]} rotation={[-Math.PI / 2, 0, 0]}>
                <planeGeometry args={[56, 30]} />
                <meshStandardMaterial color="#EFE2D0" />
              </mesh>

              <MandapMesh />

              {/* Doors */}
              {VENUE_FIXTURES.doors.map((d) => (
                <mesh key={d.id} position={[d.x, 1.2, d.y]}>
                  <boxGeometry args={[1.6, 2.4, 0.35]} />
                  <meshStandardMaterial color="#5C162E" />
                </mesh>
              ))}

              {/* Heaters as glowing cones */}
              {VENUE_FIXTURES.heaters.map((h) => (
                <group key={h.id} position={[h.x, 0.9, h.y]}>
                  <mesh>
                    <coneGeometry args={[0.45, 1.8, 10]} />
                    <meshStandardMaterial color="#E07A22" emissive="#FF8C24" emissiveIntensity={0.8} />
                  </mesh>
                </group>
              ))}

              {/* Instanced chairs */}
              <InstancedChairs tables={tables} sideFilter={sideFilter} />

              {/* Tables + highlight rings + draught streaks */}
              {tables.map((t) => {
                const used = seatsByTable.get(t.id) ?? 0;
                const dimmed = sideFilter !== "all" && t.side !== sideFilter;
                const color = tableFillColor(used, t.capacity, dimmed);
                const isSelected = t.id === selectedTable?.id;
                const badge = highlightBadges.get(t.id);

                return (
                  <group key={t.id} position={[t.x, 0, t.y]}>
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
                        <ringGeometry args={[1.05, 1.25, 20]} />
                        <meshBasicMaterial color="#D99B26" />
                      </mesh>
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
                                : "#E09F3E"
                            }
                          />
                        </mesh>
                        <Html position={[0, 1.85, 0]} center distanceFactor={18}>
                          <div className="whitespace-nowrap rounded bg-[#2E131B]/90 px-1.5 py-0.5 text-[10px] font-semibold text-[#FAF5EE] shadow">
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
                selectedTable={selectedTable}
                seatIndex={seatIndex}
                prefersReducedMotion={prefersReducedMotion}
                onPerfSample={(fps, triangles) => setPerf({ fps, triangles })}
              />
            </Canvas>
          </CanvasErrorBoundary>

          {/* Subtle HUD */}
          <div className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-[#2E131B]/80 px-2 py-1 text-[10px] text-[#F6DFB2]">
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

              {/* Chair picker */}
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

              {/* Rules affecting this table */}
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

