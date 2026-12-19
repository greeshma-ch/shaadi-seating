export interface FixturePoint {
  id: string;
  label: string;
  x: number;
  y: number;
}

export interface VenueFixtures {
  mandap: FixturePoint & { width: number; depth: number };
  doors: FixturePoint[];
  heaters: FixturePoint[];
}

/**
 * Shared venue fixtures (in hall metres, matching Table x/y coordinates).
 * Used by both the 2D SVG floor plan and the 3D hall scene so they never disagree.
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
    { id: "DOOR_NW", label: "DOOR", x: 0.0, y: -1.2 },
    { id: "DOOR_NE", label: "DOOR", x: 44.0, y: -1.2 },
    { id: "DOOR_SW", label: "DOOR", x: 0.0, y: 17.2 },
    { id: "DOOR_SE", label: "DOOR", x: 44.0, y: 17.2 },
  ],
  heaters: [
    { id: "HEATER_1", label: "Heater W", x: 12.0, y: 8.0 },
    { id: "HEATER_2", label: "Heater C", x: 22.0, y: 8.0 },
    { id: "HEATER_3", label: "Heater E", x: 32.0, y: 8.0 },
  ],
};

