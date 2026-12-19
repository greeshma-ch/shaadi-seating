export interface FixturePoint {
  id: string;
  label: string;
  x: number;
  y: number;
}

export interface AisleBand {
  id: string;
  label: string;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface VenueFixtures {
  mandap: FixturePoint & { width: number; depth: number };
  doors: FixturePoint[];
  heaters: FixturePoint[];
  aisles: AisleBand[];
}

/**
 * Shared venue fixtures & aisle runners (in hall metres, matching Table x/y coordinates).
 * Used by both the 2D SVG floor plan and the 3D hall scene so they never disagree.
 *
 * 4-column x 11-row hall:
 * - Bride columns: x = 3.0, 7.0; Groom columns: x = 14.0, 18.0
 * - 3m central Bride's aisle: x = 9.0..12.0 (centred at 10.5) from entrance (y=47.0) to mandap front (y=-1.2)
 * - 2m cross aisle: y = 20.0..22.0; side aisles: x = -1.2..0.4 and x = 20.6..22.2
 * - Heaters sit outside the aisle bands against the outer walls (x = -1.8 and x = 22.8).
 */
export const VENUE_FIXTURES: VenueFixtures = {
  mandap: {
    id: "MANDAP",
    label: "MANDAP / STAGE",
    x: 10.5,
    y: -2.8,
    width: 11.0,
    depth: 3.2,
  },
  doors: [
    { id: "DOOR_ENTRANCE_W", label: "DOOR", x: 9.2, y: 47.0 },
    { id: "DOOR_ENTRANCE_E", label: "DOOR", x: 11.8, y: 47.0 },
  ],
  heaters: [
    { id: "HEATER_NW", label: "Heater NW", x: -1.8, y: 10.0 },
    { id: "HEATER_SW", label: "Heater SW", x: -1.8, y: 32.0 },
    { id: "HEATER_NE", label: "Heater NE", x: 22.8, y: 10.0 },
    { id: "HEATER_SE", label: "Heater SE", x: 22.8, y: 32.0 },
  ],
  aisles: [
    { id: "AISLE_BRIDE_WALK", label: "Central Aisle", xMin: 9.0, xMax: 12.0, yMin: -1.2, yMax: 47.0 },
    { id: "AISLE_CROSS", label: "Cross Aisle", xMin: -1.2, xMax: 22.2, yMin: 20.0, yMax: 22.0 },
    { id: "AISLE_WEST", label: "West Side Aisle", xMin: -1.2, xMax: 0.4, yMin: -1.2, yMax: 47.0 },
    { id: "AISLE_EAST", label: "East Side Aisle", xMin: 20.6, xMax: 22.2, yMin: -1.2, yMax: 47.0 },
  ],
};
