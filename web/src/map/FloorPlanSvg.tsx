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
}

function getFillColors(used: number, capacity: number): { bg: string; border: string; text: string } {
  if (used === 0) {
    return { bg: "#FAF5EE", border: "#C8B6A2", text: "#4A2C2A" };
  }
  const ratio = used / Math.max(1, capacity);
  if (ratio >= 0.95) {
    return { bg: "#5C162E", border: "#3F0D1E", text: "#FAF5EE" };
  }
  if (ratio >= 0.6) {
    return { bg: "#E6A93B", border: "#B57913", text: "#2D1606" };
  }
  return { bg: "#F6DFB2", border: "#C68D2E", text: "#3B1E14" };
}

export function FloorPlanSvg({
  tables,
  units,
  assignments,
  selectedTableId,
  onSelectTable,
  movedFromTableIds,
  movedToTableIds,
}: FloorPlanSvgProps) {
  const unitMap = new Map(units.map((u) => [u.id, u]));
  const seatsByTable = new Map<string, number>();
  for (const [unitId, tableId] of assignments) {
    const unit = unitMap.get(unitId);
    if (unit) {
      seatsByTable.set(tableId, (seatsByTable.get(tableId) ?? 0) + unit.size);
    }
  }

  const maxX = Math.max(...tables.map((t) => t.x), 42);
  const maxY = Math.max(...tables.map((t) => t.y), 14);
  const padX = 52;
  const topStageH = 74;
  const bottomPad = 56;
  const scaleX = 12.5;
  const scaleY = 18.0;
  const svgWidth = Math.round(maxX * scaleX + padX * 2);
  const svgHeight = Math.round(maxY * scaleY + topStageH + bottomPad);

  const toSvgX = (xm: number) => padX + xm * scaleX;
  const toSvgY = (ym: number) => topStageH + ym * scaleY;

  const mandapX = toSvgX(VENUE_FIXTURES.mandap.x);
  const mandapY = toSvgY(VENUE_FIXTURES.mandap.y);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5C162E]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3.5 w-3.5 rounded-full border border-[#C68D2E] bg-[#F6DFB2]" />
            Light (&lt;60%)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3.5 w-3.5 rounded-full border border-[#B57913] bg-[#E6A93B]" />
            Filling (60–94%)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3.5 w-3.5 rounded-full border border-[#3F0D1E] bg-[#5C162E]" />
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
          {(movedFromTableIds?.size || movedToTableIds?.size) ? (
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
        <span className="text-[11px] text-[#7B524B] sm:hidden">Swipe hall ↔ to tap any table</span>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-[#E2D0BA] bg-[#FFFBF5] p-3 shadow-inner">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="min-w-[600px] w-full h-auto select-none"
          role="img"
          aria-label="Wedding hall seating floor plan with 44 tables, mandap, heaters, and doors"
        >
          {/* Shared Mandap / Stage fixture */}
          <rect
            x={mandapX - 110}
            y={Math.max(8, mandapY - 18)}
            width={220}
            height={34}
            rx={17}
            fill="#5C162E"
          />
          <text
            x={mandapX}
            y={Math.max(8, mandapY - 18) + 21}
            textAnchor="middle"
            fill="#FAF5EE"
            fontSize={12}
            fontWeight="700"
            letterSpacing="2"
          >
            {VENUE_FIXTURES.mandap.label}
          </text>

          {/* Shared Doors */}
          {VENUE_FIXTURES.doors.map((door) => {
            const dx = toSvgX(door.x);
            const dy = toSvgY(door.y);
            return (
              <g key={door.id}>
                <rect
                  x={dx - 22}
                  y={dy - 10}
                  width={44}
                  height={20}
                  rx={4}
                  fill="#EFE2D0"
                  stroke="#8A5A44"
                  strokeWidth={1}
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

          {/* Shared Heaters */}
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
                  y={hy + 15}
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
            const used = seatsByTable.get(table.id) ?? 0;
            const colors = getFillColors(used, table.capacity);
            const isSelected = table.id === selectedTableId;
            const isMovedFrom = movedFromTableIds?.has(table.id) ?? false;
            const isMovedTo = movedToTableIds?.has(table.id) ?? false;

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
                aria-label={`Table ${table.id}, ${used} of ${table.capacity} seats${
                  table.wheelchair_spots > 0 ? ", wheelchair accessible" : ""
                }${table.draught ? ", draughty" : ""}${isMovedFrom ? ", moved from" : ""}${
                  isMovedTo ? ", moved to" : ""
                }`}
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
                    stroke="#D99B26"
                    strokeWidth={2.5}
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={20}
                  fill={colors.bg}
                  stroke={colors.border}
                  strokeWidth={table.draught ? 2.2 : 1.8}
                  strokeDasharray={table.draught ? "4 2.5" : undefined}
                />
                <text
                  x={cx}
                  y={cy - 2}
                  textAnchor="middle"
                  fill={colors.text}
                  fontSize={10}
                  fontWeight="700"
                >
                  {table.id}
                </text>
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
                {table.wheelchair_spots > 0 && (
                  <g transform={`translate(${cx + 13}, ${cy - 18})`}>
                    <circle r={7} fill="#FAF5EE" stroke="#5C162E" strokeWidth={1} />
                    <text x={0} y={3} textAnchor="middle" fontSize={9} fill="#5C162E">
                      ♿
                    </text>
                  </g>
                )}
                {table.draught && (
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
        </svg>
      </div>
    </div>
  );
}
