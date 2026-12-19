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
 * Note: Event tables sit at x in {2,6,10,14,18,22,26,30,34,38,42} and y in {2,6,10,14},
 * with chair radius ~1.42m. Tables T06, T17, T28, T39 occupy x=22.0 ("shared" column),
 * so the clear central walkways run along x=20.0 (bride-side divider), x=24.0 (groom-side divider),
 * and y=8.0 (centre cross-aisle), plus side aisles at x=-0.2 and x=44.2.
 */
export const VENUE_FIXTURES: VenueFixtures = {
  mandap: {
    id: "MANDAP",
    label: "MANDAP / STAGE",
    x: 22.0,
    y: -2.2,
    width: 14.0,
    depth: 3.0,
  },
  doors: [
    { id: "DOOR_NW", label: "DOOR", x: -0.2, y: -1.2 },
    { id: "DOOR_NE", label: "DOOR", x: 44.2, y: -1.2 },
    { id: "DOOR_SW", label: "DOOR", x: -0.2, y: 17.2 },
    { id: "DOOR_SE", label: "DOOR", x: 44.2, y: 17.2 },
  ],
  heaters: [
    { id: "HEATER_1", label: "Heater W", x: 12.0, y: 8.0 },
    { id: "HEATER_2", label: "Heater C", x: 22.0, y: 8.0 },
    { id: "HEATER_3", label: "Heater E", x: 32.0, y: 8.0 },
  ],
  aisles: [
    { id: "AISLE_WEST", label: "West Side Aisle", xMin: -1.2, xMax: 0.4, yMin: -0.5, yMax: 16.5 },
    { id: "AISLE_EAST", label: "East Side Aisle", xMin: 43.6, xMax: 45.2, yMin: -0.5, yMax: 16.5 },
    { id: "AISLE_CENTER_H", label: "Central Cross Aisle", xMin: -1.2, xMax: 45.2, yMin: 7.5, yMax: 8.5 },
    { id: "AISLE_FRONT_H", label: "Mandap Front Aisle", xMin: -1.2, xMax: 45.2, yMin: -0.5, yMax: 0.4 },
  ],
};
