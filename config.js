/* Default settings for everyone who uses this plugin.
 * A user can still change them on their own device from the Settings section. */
window.ROD_CONFIG = {
  allParts: true,       // false: mark rods only. true: also the top centre of walls, footings, plates and other parts
  color: "blue",        // text mark: blue, red, green, pink or black
  pointColor: "pink",   // point: the same choices. Pink is Trimble's own markup color
  showText: true,       // text mark with a line to the point
  showPoint: true,      // Trimble's own point, with its coordinate on it
  keep: true,           // points come back after a page refresh, until the user deletes them
  showLevel: true,      // also write the level (Z)
  labelDistance: 0.6,   // how far the text sits from the rod, in metres

  // All coordinates are whole mm.
  // Only needed when the model is NOT drawn in site coordinates.
  shiftE: 0,            // mm added to E
  shiftN: 0,            // mm added to N
  rotation: 0,          // degrees, counter-clockwise, applied before the shift

  maxObjects: 5000,     // safety limit for one run

  // Different defaults for one project, by Trimble Connect project id:
  // projects: { "projectIdHere": { shiftE: 512000000, shiftN: 2756000000 } }
  projects: {}
};
