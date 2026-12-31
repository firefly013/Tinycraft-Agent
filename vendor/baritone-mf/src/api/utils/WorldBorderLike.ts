// Minimal TS replacement for Minecraft's WorldBorder (bounds access only).

export interface WorldBorderLike {
  getMinX(): number
  getMaxX(): number
  getMinZ(): number
  getMaxZ(): number
}
