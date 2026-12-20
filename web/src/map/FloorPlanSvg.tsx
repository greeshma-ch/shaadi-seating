import type { Table, Unit } from "../planner/types";
import { VENUE_FIXTURES } from "./venueFixtures";

interface FloorPlanSvgProps {
  tables: Table[];
  units: Unit[];
  assignments: Array<[string, string]>;
  selectedTableId: string | null;
  onSelectTable: (tableId: string) => void;
  movedFromTableIds?: Set<string>;
  movedToTableIds?: Set<string>;
  pathPoints?: Array<{ x: number; y: number }>;
  guestMode?: boolean;
}

function getFillColors(used: number, capacity: number): { bg: string; border: string; text: string } {
  const ratio = used / Math.max(1, capacity);
  if (ratio >= 0.95) {
    return { bg: "#B8533C", border: "#7A2D1D", text: "#FAF5EE" };
  }
  if (ratio >= 0.6) {
    return { bg: "#E8A8B4", border: "#9E4B5B", text: "#2E131B" };
  }
  return { bg: "#F3E1C0", border: "#B58D4C", text: "#2E131B" };
}

export function FloorPlanSvg({
  tables,
  units,
  assignments,
  selectedTableId,
  onSelectTable,
  movedFromTableIds,
  movedToTableIds,
  pathPoints,
  guestMode = false,
}: FloorPlanSvgProps) {
  const unitMap = new Map(units.map((u) => [u.id, u]));
  const seatsByTable = new Map<string, number>();
  for (const [unitId, tableId] of assignments) {
    const unit = unitMap.get(unitId);
    if (unit) {
      seatsByTable.set(tableId, (seatsByTable.get(tableId) ?? 0) + unit.size);
    }
  }

  const minX = -3.0;
  const maxX = 24.0;
  const minY = -5.0;
  const maxY = 49.0;
  const scaleX = 20.0;
  const scaleY = 14.5;
  const svgWidth = Math.round((maxX - minX) * scaleX);
  const svgHeight = Math.round((maxY - minY) * scaleY);

  const toSvgX = (xm: number) => (xm - minX) * scaleX;
  const toSvgY = (ym: number) => (ym - minY) * scaleY;

  const mandapX = toSvgX(VENUE_FIXTURES.mandap.x);
  const mandapY = toSvgY(VENUE_FIXTURES.mandap.y);
  const mandapW = VENUE_FIXTURES.mandap.width * scaleX;
  const mandapH = VENUE_FIXTURES.mandap.depth * scaleY;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5C162E]">
        <div className="flex flex-wrap items-center gap-3">
          {guestMode ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-[#D4AF37] bg-[#FFF6E8]" />
                Your table
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-4 bg-[#D4AF37]" />
                Walking path
              </span>
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true">♿</span> Accessible
              </span>
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true">▲</span> Heater
              </span>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-3.5 w-3.5 rounded-full border border-[#B58D4C] bg-[#F3E1C0]" />
                Available (&lt;60%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-3.5 w-3.5 rounded-full border border-[#9E4B5B] bg-[#E8A8B4]" />
                Filling (60–94%)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-3.5 w-3.5 rounded-full border border-[#7A2D1D] bg-[#B8533C]" />
                Full (95%+)
              </span>
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true">♿</span> Accessible
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-dashed border-[#5C162E]" />
                〰 Draughty
              </span>
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true">▲</span> Heater
              </span>
            </>
          )}
          {!guestMode && (movedFromTableIds?.size || movedToTableIds?.size) ? (
            <>
              <span className="inline-flex items-center gap-1 font-semibold text-[#9A4D00]">
                <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-dashed border-[#C96B00]" />
                ↩ Moved from
              </span>
              <span className="inline-flex items-center gap-1 font-semibold text-[#1D6B3A]">
                <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-[#1D6B3A]" />
                ↪ Moved to
              </span>
            </>
          ) : null}
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-3 shadow-inner">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="mx-auto w-full max-w-[540px] h-auto select-none"
          role="img"
          aria-label="Wedding hall seating floor plan with 44 tables, central aisle, mandap at top, heaters, and entrance doors"
        >
          {/* Lighter aisle runners */}
          {VENUE_FIXTURES.aisles.map((aisle) => {
            const ax = toSvgX(aisle.xMin);
            const ay = toSvgY(aisle.yMin);
            const aw = (aisle.xMax - aisle.xMin) * scaleX;
            const ah = (aisle.yMax - aisle.yMin) * scaleY;
            return (
              <rect
                key={aisle.id}
                x={ax}
                y={ay}
                width={aw}
                height={ah}
                fill="#F5E9D6"
                rx={4}
              />
            );
          })}

          {/* Shared Mandap / Stage fixture at top */}
          <rect
            x={mandapX - mandapW / 2}
            y={mandapY - mandapH / 2}
            width={mandapW}
            height={mandapH}
            rx={14}
            fill="#5C162E"
            stroke="#D4AF37"
            strokeWidth={2}
          />
          <text
            x={mandapX}
            y={mandapY + 5}
            textAnchor="middle"
            fill="#FFF6E8"
            fontSize={13}
            fontWeight="700"
            letterSpacing="2"
          >
            {VENUE_FIXTURES.mandap.label}
          </text>

          {/* Side labels */}
          <text x={toSvgX(5.0)} y={toSvgY(-0.5)} textAnchor="middle" fill="#6E4942" fontSize={11} fontWeight="700">
            BRIDE SIDE
          </text>
          <text x={toSvgX(16.0)} y={toSvgY(-0.5)} textAnchor="middle" fill="#6E4942" fontSize={11} fontWeight="700">
            GROOM SIDE
          </text>

          {/* Shared Entrance Doors at bottom */}
          {VENUE_FIXTURES.doors.map((door) => {
            const dx = toSvgX(door.x);
            const dy = toSvgY(door.y);
            return (
              <g key={door.id}>
                <rect
                  x={dx - 24}
                  y={dy - 10}
                  width={48}
                  height={20}
                  rx={4}
                  fill="#EFE2D0"
                  stroke="#5C162E"
                  strokeWidth={1.2}
                />
                <text
                  x={dx}
                  y={dy + 4}
                  textAnchor="middle"
                  fill="#5C162E"
                  fontSize={9}
                  fontWeight="700"
                >
                  {door.label}
                </text>
              </g>
            );
          })}

          {/* Shared Heaters against outer walls */}
          {VENUE_FIXTURES.heaters.map((heater) => {
            const hx = toSvgX(heater.x);
            const hy = toSvgY(heater.y);
            return (
              <g key={heater.id} aria-label={heater.label}>
                <polygon
                  points={`${hx},${hy - 9} ${hx - 8},${hy + 6} ${hx + 8},${hy + 6}`}
                  fill="#E07A22"
                  stroke="#5C162E"
                  strokeWidth={1.2}
                />
                <text
                  x={hx}
                  y={hy + 17}
                  textAnchor="middle"
                  fill="#8B3A00"
                  fontSize={8}
                  fontWeight="700"
                >
                  {heater.label}
                </text>
              </g>
            );
          })}

          {/* Tables */}
          {tables.map((table) => {
            const cx = toSvgX(table.x);
            const cy = toSvgY(table.y);
            const used = guestMode ? 0 : (seatsByTable.get(table.id) ?? 0);
            const isSelected = table.id === selectedTableId;
            const colors = guestMode
              ? {
                  bg: isSelected ? "#FFF6E8" : "#FAF5EE",
                  border: isSelected ? "#5C162E" : "#B58D4C",
                  text: "#2E131B",
                }
              : getFillColors(used, table.capacity);
            const isMovedFrom = !guestMode && (movedFromTableIds?.has(table.id) ?? false);
            const isMovedTo = !guestMode && (movedToTableIds?.has(table.id) ?? false);
            const displayLabel = table.label ?? table.id;
            const ariaDesc = guestMode
              ? `Table ${displayLabel}${isSelected ? ", your table" : ""}${
                  table.wheelchair_spots > 0 ? ", wheelchair accessible" : ""
                }`
              : `Table ${displayLabel}, ${used} of ${table.capacity} seats${
                  table.wheelchair_spots > 0 ? ", wheelchair accessible" : ""
                }${table.draught ? ", draughty" : ""}${isMovedFrom ? ", moved from" : ""}${
                  isMovedTo ? ", moved to" : ""
                }`;

            return (
              <g
                key={table.id}
                onClick={() => onSelectTable(table.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectTable(table.id);
                  }
                }}
                role="button"
                tabIndex={0}
                aria-label={ariaDesc}
                className="cursor-pointer focus:outline-none"
              >
                <circle cx={cx} cy={cy} r={24} fill="transparent" />
                {isMovedFrom && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={25}
                    fill="none"
                    stroke="#C96B00"
                    strokeWidth={2.5}
                    strokeDasharray="4 2"
                  />
                )}
                {isMovedTo && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={23}
                    fill="none"
                    stroke="#1D6B3A"
                    strokeWidth={2.5}
                  />
                )}
                {isSelected && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={26}
                    fill="none"
                    stroke="#D4AF37"
                    strokeWidth={2.5}
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={20}
                  fill={colors.bg}
                  stroke={colors.border}
                  strokeWidth={!guestMode && table.draught ? 2.2 : 1.8}
                  strokeDasharray={!guestMode && table.draught ? "4 2.5" : undefined}
                />
                <text
                  x={cx}
                  y={guestMode ? cy + 3 : cy - 2}
                  textAnchor="middle"
                  fill={colors.text}
                  fontSize={10}
                  fontWeight="700"
                >
                  {displayLabel}
                </text>
                {!guestMode && (
                  <text
                    x={cx}
                    y={cy + 9}
                    textAnchor="middle"
                    fill={colors.text}
                    fontSize={8.5}
                    fontWeight="600"
                  >
                    {used}/{table.capacity}
                  </text>
                )}
                {table.wheelchair_spots > 0 && (
                  <g transform={`translate(${cx + 13}, ${cy - 18})`}>
                    <circle r={7} fill="#FAF5EE" stroke="#5C162E" strokeWidth={1} />
                    <text x={0} y={3} textAnchor="middle" fontSize={9} fill="#5C162E">
                      ♿
                    </text>
                  </g>
                )}
                {!guestMode && table.draught && (
                  <g transform={`translate(${cx - 14}, ${cy - 18})`}>
                    <circle r={7} fill="#FAF5EE" stroke="#8A5A44" strokeWidth={1} />
                    <text
                      x={0}
                      y={3}
                      textAnchor="middle"
                      fontSize={9}
                      fill="#5C162E"
                      fontWeight="700"
                    >
                      〰
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {pathPoints && pathPoints.length > 1 && (
            <g aria-label="Walking path from entrance to your table">
              <polyline
                fill="none"
                stroke="#5C162E"
                strokeWidth={5}
                strokeLinecap="round"
                strokeLinejoin="round"
                points={pathPoints.map((p) => `${toSvgX(p.x)},${toSvgY(p.y)}`).join(" ")}
              />
              <polyline
                fill="none"
                stroke="#D4AF37"
                strokeWidth={2.5}
                strokeDasharray="6 4"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={pathPoints.map((p) => `${toSvgX(p.x)},${toSvgY(p.y)}`).join(" ")}
              />
              <circle
                cx={toSvgX(pathPoints[0].x)}
                cy={toSvgY(pathPoints[0].y)}
                r={5}
                fill="#5C162E"
                stroke="#FFF6E8"
                strokeWidth={1.5}
              />
              <circle
                cx={toSvgX(pathPoints[pathPoints.length - 1].x)}
                cy={toSvgY(pathPoints[pathPoints.length - 1].y)}
                r={6}
                fill="#D4AF37"
                stroke="#5C162E"
                strokeWidth={2}
              />
            </g>
          )}

          {guestMode &&
            selectedTableId &&
            (() => {
              const sel = tables.find((t) => t.id === selectedTableId);
              if (!sel) return null;
              const scx = toSvgX(sel.x);
              const scy = toSvgY(sel.y);
              return (
                <g pointerEvents="none">
                  <rect
                    x={scx - 26}
                    y={scy - 38}
                    width={52}
                    height={13}
                    rx={4}
                    fill="#5C162E"
                    stroke="#D4AF37"
                    strokeWidth={1}
                  />
                  <text
                    x={scx}
                    y={scy - 28.5}
                    textAnchor="middle"
                    fill="#FFF6E8"
                    fontSize={8}
                    fontWeight="700"
                  >
                    Your table
                  </text>
                </g>
              );
            })()}
        </svg>
      </div>
    </div>
  );
}
