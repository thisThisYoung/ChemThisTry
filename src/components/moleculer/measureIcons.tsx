// ---------------------------------------------------------------------------
// Measure / edit toolbox icons for the 3D viewer.
//
// These four tools previously borrowed generic lucide glyphs that carried no
// chemistry meaning: a bare triangle for the bond angle, a node graph for the
// dihedral, a bare "+" for "add hydrogen" and a bare "×" for "delete atom".
// They are redrawn here as small molecular glyphs so each one describes what
// the tool actually does:
//
//   AngleIcon       three atoms (ball & stick) with the angle arc
//   DihedralIcon    two parallelogram planes hinged on a shared edge + rotation arc
//   AddHIcon        a heavy atom bonded to an "H", with an "add" plus badge
//   DeleteAtomIcon  an atom with a centred "×" delete mark
//
// Geometry follows RingIcon (fragments.tsx): 22×22 viewBox, ~1.6 stroke,
// `currentColor` everywhere so the toolbox active/idle colours still apply.
// ---------------------------------------------------------------------------
import type { ReactNode } from 'react'

type IconProps = {
  size?: number
  color?: string
}

function Glyph({
  size = 18,
  color = 'currentColor',
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 22 22"
      fill="none"
      stroke={color}
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  )
}

/** Bond angle: three atoms joined by two bonds, with the measured arc. */
export function AngleIcon({ size = 18, color = 'currentColor' }: IconProps) {
  return (
    <Glyph size={size} color={color}>
      {/* two bonds meeting at the central (apex) atom */}
      <path d="M3.54 5.35 L11 16 L18.46 5.35" />
      {/* the angle arc, centred on the apex, radius 6 */}
      <path d="M7.56 11.09 A 6 6 0 0 1 14.44 11.09" strokeWidth="1.3" />
      <circle cx="11" cy="16" r="1.5" fill={color} stroke="none" />
      <circle cx="3.54" cy="5.35" r="1.25" fill={color} stroke="none" />
      <circle cx="18.46" cy="5.35" r="1.25" fill={color} stroke="none" />
    </Glyph>
  )
}

/** Dihedral: two parallelogram planes hinged on a shared edge (one upright, one lying flat) plus the rotation arc. */
export function DihedralIcon({ size = 18, color = 'currentColor' }: IconProps) {
  return (
    <Glyph size={size} color={color}>
      {/* upright plane (behind), slightly darker so the two planes read apart in monochrome */}
      <polygon points="4.2,17.2 10.4,14.4 12.2,4.2 6.0,7.0" fill={color} opacity="0.45" stroke="none" />
      {/* flat plane (in front) */}
      <polygon points="4.2,17.2 10.4,14.4 18.2,16.2 12.0,19.2" fill={color} opacity="0.18" stroke="none" />
      {/* shared hinge edge */}
      <path d="M4.2 17.2 L10.4 14.4" strokeWidth="2" />
      {/* plane outlines */}
      <path d="M4.2 17.2 L6.0 7.0 L12.2 4.2 L10.4 14.4" />
      <path d="M4.2 17.2 L12.0 19.2 L18.2 16.2 L10.4 14.4" />
      {/* rotation arc from the upright plane to the flat plane: a true circular arc
          (centre 6.53,14.82 / r 7.5), drawn clockwise so it bulges to the upper right */}
      <path d="M7.6 7.4 A 7.5 7.5 0 0 1 13.9 16.2" strokeWidth="1.9" />
      <polygon points="14.3,17.75 12.98,16.44 14.82,15.96" fill={color} stroke="none" />
    </Glyph>
  )
}

/** Add hydrogen: heavy atom bonded to an H, plus the "add" badge. */
export function AddHIcon({ size = 18, color = 'currentColor' }: IconProps) {
  return (
    <Glyph size={size} color={color}>
      {/* "add" badge, top-left */}
      <path d="M2.7 5.2 H7.3 M5 2.9 V7.5" strokeWidth="1.5" />
      {/* heavy atom */}
      <circle cx="8.8" cy="14.6" r="3.3" />
      {/* bond out to the hydrogen */}
      <path d="M10.9 12.5 L13.3 10.1" />
      {/* the H itself, drawn as strokes so it scales like the rest */}
      <path d="M13.5 7 V11.5 M17 7 V11.5 M13.5 9.25 H17" strokeWidth="1.4" />
    </Glyph>
  )
}

/** Delete atom: an atom with a centred delete "×" mark. */
export function DeleteAtomIcon({ size = 18, color = 'currentColor' }: IconProps) {
  return (
    <Glyph size={size} color={color}>
      {/* the atom, centred and sized to match the other toolbox glyphs */}
      <circle cx="11" cy="11" r="7" />
      {/* "×" delete mark, centred inside the atom */}
      <path d="M7 7 L15 15 M15 7 L7 15" strokeWidth="1.7" />
    </Glyph>
  )
}
