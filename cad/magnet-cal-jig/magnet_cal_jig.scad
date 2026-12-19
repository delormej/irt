// ============================================================================
// Inside Ride e-Motion Magnet Calibration Jig (Power HD 1201MG Servo)
// ============================================================================
// Replaces the hand-held wooden block shown in magnet-calibration-3.jpg with
// a hands-free, side-loading C-clip harness that snaps onto the exposed upper
// body of the Power HD 1201MG servo (without removing the magnet arm) and
// registers against the vertical edge of the black backing plate via a
// zero-support slide-in dovetail cleat.
//
// Dual zero-parallax reference system:
//   1. Lower flat gauge deck (z = 0..deck_h): debossed (or embossed) radial
//      tangent lines aligned to the straight top/leading edge of the teardrop
//      magnet arm for 800, 1000, 1150, 1300 us (plus 50 us / 25 us ticks).
//   2. Raised outer curved bezel rim (z = deck_h..arm_top_z): sits 0.8 mm
//      outside the sweeping magnet-arm nose tip with crisp V-notches at
//      800, 1000, 1150, 1300 us and 25 us fine micro-adjust ticks (~2.4 mm
//      pitch) for reading servo offset directly with minimal parallax.
//
// Coordinate frame (top-down view matching magnet-calibration-2/3.jpg):
//   Origin (0, 0, 0): servo output shaft centerline, top of backing plate.
//   +X : right (into the black backing plate)
//   -X : left  (out over empty air, toward flywheel / gauge arc)
//   +Y : up    (toward chamfered plate corner & near mounting ear)
//   -Y : down  (toward long servo body, 1201MG label & far mounting ear)
//   +Z : up    (away from backing plate toward magnet arm top face)
//
// Print layout (part parameter):
//   "both"              : main jig + slide-in plate-edge cleat on z = 0 (default)
//   "main"              : main jig only (flat on z = 0; enable build-plate-only
//                         supports under the two short C-clip wrap-around arms)
//   "cleat"             : backing-plate registration cleat only (0 supports)
//   "preview_assembled" : assembled view with translucent ghost servo, backing
//                         plate, and teardrop magnet arm at calibration angle
//
// Compatibility: OpenSCAD 2021.01+
// ============================================================================

/* [Render / Export Mode] */
// Which geometry to generate
part = "preview_assembled"; // [both, main, cleat, preview_assembled]

// Magnet arm angle (us) shown only when part == "preview_assembled"
preview_arm_us = 1000; // [700:25:1400]

// Label & tick relief style on the flat deck
label_style = "debossed"; // [debossed, embossed]

/* [Servo — Power HD 1201MG (Datasheet + Photo Estimates; Verify w/ Calipers)] */
// Body width across the two long vertical faces (X)
servo_w = 20.5;
// Body length between the two short vertical faces (Y)
servo_l = 40.7;
// Output shaft center offset from the NEAR (+Y) body short face
servo_shaft_from_near = 10.25;
// Mounting tab thickness sitting on top of the backing plate (z = 0..tab_h)
servo_tab_h = 2.5;
// Mounting tab overhang past each short body face (for preview ghost)
servo_tab_overhang = 7.5;
// Clearance to clear button-head mounting screw heads on top of the tabs
servo_screw_top_z = 5.0;
// Top face of servo plastic case above backing plate (z = 0)
servo_case_top_z = 12.2;
// Slip clearance between servo case walls and harness inner faces
servo_fit_clear = 0.25;

/* [Backing Plate Registration] */
// Distance from servo -X body face to vertical -X edge of black backing plate
plate_edge_overhang = 2.5;
// Thickness of black backing plate (determines how far the cleat drops below z=0)
plate_thickness = 3.2;
// Slip clearance between cleat inner face and backing plate -X edge
plate_fit_clear = 0.15;

/* [Teardrop Magnet Arm (Measured from magnet-calibration-2.jpg; Verify w/ Calipers)] */
// Center-to-center distance from servo shaft to magnet center
arm_center_dist = 36.2;
// Outer radius at pivot end (sets tangent offset of straight leading edge)
arm_pivot_r = 14.5;
// Outer radius at magnet end (sweeping tip radius = arm_center_dist + arm_mag_r)
arm_mag_r = 22.8;
// Magnet disc diameter (1.00 in neodymium disc)
magnet_dia = 25.4;
// Height of bottom surface of magnet arm above backing plate (z = 0)
arm_bottom_z = 13.5;
// Height of top surface of magnet arm above backing plate (z = 0)
arm_top_z = 24.5;

/* [Calibration Sweep (Measured from Wood Block in magnet-calibration-3.jpg)] */
// Servo travel sensitivity (deg per microsecond; ~0.0928 = 92.8 deg / 1000 us)
deg_per_us = 0.0928;
// Straight top/leading edge angle at 800 us (deg down from horizontal -X)
edge_angle_800 = 1.0;
// Lowest tick on the gauge arc (us)
arc_min_us = 700;
// Highest tick on the gauge arc (us)
arc_max_us = 1400;
// Fine tick increment (us)
fine_tick_us = 25;
// Medium tick increment (us)
mid_tick_us = 50;
// Core labeled positions matching the wood block
major_positions = [800, 1000, 1150, 1300];
// End-cap reference labels
end_positions = [700, 1400];

/* [Harness & Gauge Structural Parameters] */
// Lower gauge deck thickness (prints flat on z = 0)
deck_h = 3.6;
// C-clip spine thickness along the servo -X long face
// Note: default 2.4 matches plate_edge_overhang (2.5) + clearances so spine
// rests cleanly on the backing plate without crossing plate_edge_x.
spine_wall = 2.4;
// C-clip wrap-around arm Z bounds (clears screw heads below and arm above)
clip_z_bot = 5.6;
clip_z_top = 9.8;
// C-clip wrap-around arm wall thickness (flexible spring fit)
clip_wall = 2.4;
// Length each rear jaw wraps inward along the servo +X face
jaw_wrap_y = 6.0;
// Radial inward preload bump on jaw tips for positive snap retention
jaw_bump = 0.35;
// Flared finger-release tab protrusion on jaw tips (+X)
jaw_tab_x = 3.2;

// Radial clearance between sweeping magnet-arm nose tip and bezel inner wall
rim_clearance = 0.8;
// Thickness of the raised zero-parallax bezel wall
rim_wall = 3.2;
// Height of raised bezel rim (flush with top surface of magnet arm)
rim_top_z = arm_top_z;
// Outer apron width beyond the bezel wall for readable position labels
label_apron_w = 18.5;
// Deboss / emboss relief depth on the flat deck
relief_depth = 0.8;

/* [Slide-in Plate-Edge Registration Cleat] */
// Cleat thickness (below z = 0, presses against vertical backing-plate edge)
cleat_wall = 3.0;
// Cleat length along Y (sits between mounting tabs: -26..+8)
cleat_len = 34.0;
// Dovetail tongue depth recessed upward into deck underside (leaves solid top)
dovetail_h = 2.0;
// Half-dovetail overhang angle flare (-X side only; +X face stays dead flat
// so the cleat prints 100% flat on z=0 with zero supports!)
dovetail_flare = 1.2;
// Print clearance for sliding dovetail fit
dovetail_clear = 0.18;
// Y coordinate of closed bottom stop for the cleat channel
cleat_y_stop = -25.0;

/* [Mesh Resolution] */
$fn = 96;

// ============================================================================
// Derived Geometry Constants
// ============================================================================
servo_x_min   = -servo_w / 2;                              // -10.25
servo_x_max   =  servo_w / 2;                              // +10.25
servo_y_max   =  servo_shaft_from_near;                    // +10.25 (near ear)
servo_y_min   =  servo_shaft_from_near - servo_l;          // -30.45 (far ear)
plate_edge_x  =  servo_x_min - plate_edge_overhang;        // -12.75

spine_x_in    =  servo_x_min - servo_fit_clear;            // -10.50
spine_x_out   =  min(plate_edge_x - plate_fit_clear,
                     spine_x_in - spine_wall);             // -13.10
clip_y_near   =  servo_y_max + servo_fit_clear;            // +10.50
clip_y_far    =  servo_y_min - servo_fit_clear;            // -30.70
clip_x_rear   =  servo_x_max + servo_fit_clear;            // +10.50

// Teardrop arm taper half-angle between centerline and straight leading edge
alpha_taper   =  asin((arm_mag_r - arm_pivot_r) / arm_center_dist);
arm_tip_r     =  arm_center_dist + arm_mag_r;              // 59.0
rim_r_in      =  arm_tip_r + rim_clearance;                // 59.8
rim_r_out     =  rim_r_in + rim_wall;                      // 63.0
deck_r_out    =  rim_r_out + label_apron_w;                // 78.5

// Exact angular mapping (deg downward/CCW from horizontal -X)
function edge_angle(us)   = edge_angle_800 + (us - 800) * deg_per_us;
function center_angle(us) = edge_angle(us) + alpha_taper;

// Polar helper measured downward from horizontal -X: 0 deg = (-1, 0), +90 = (0, -1)
function pol(r, deg) = [-r * cos(deg), -r * sin(deg)];

// Arc sweep bounds (centerline angle governs the bezel rim & tip ticks)
// Extra +/-7.5 deg padding keeps the end gussets completely clear of 700/1400 labels.
rim_ang_min = center_angle(arc_min_us) - 7.5;
rim_ang_max = center_angle(arc_max_us) + 7.5;

// Deck top (+Y) and bottom (-Y) angular extents
deck_top_y  = max(clip_y_near + clip_wall + 1.0,
                  arm_pivot_r * cos(edge_angle(arc_min_us)) + 12.5);
deck_ang_min = edge_angle(arc_min_us) - 9.0;
deck_ang_max = rim_ang_max + 2.5;

// Dovetail channel reference X (cleat +X face hugs plate_edge_x - plate_fit_clear)
cleat_x_in   = plate_edge_x - plate_fit_clear;             // -12.90
cleat_x_mid  = cleat_x_in - cleat_wall / 2;                // -14.40

// Gusset rib angles positioned cleanly clear of all major & end labels
gusset_angles_us = [arc_min_us - 58, 900, 1075, 1225, arc_max_us + 58];

// Sanity checks echoed to console on every render
echo(str("=== Magnet Cal Jig Summary ==="));
echo(str("Servo box X=[", servo_x_min, ", ", servo_x_max, "] Y=[", servo_y_min, ", ", servo_y_max, "]"));
echo(str("Plate edge X=", plate_edge_x, ", spine_x_out=", spine_x_out, ", cleat_x_in=", cleat_x_in));
echo(str("Arm taper=", round(alpha_taper*100)/100, " deg, tip_r=", arm_tip_r, " mm, rim_r_in=", rim_r_in, " mm"));
echo(str("25us tick pitch at rim=", round(rim_r_in * (fine_tick_us * deg_per_us) * PI / 180 * 100)/100, " mm"));
echo(str("Leading edge angles: 800=", round(edge_angle(800)*10)/10,
         " 1000=", round(edge_angle(1000)*10)/10,
         " 1150=", round(edge_angle(1150)*10)/10,
         " 1300=", round(edge_angle(1300)*10)/10, " deg"));
echo(str("Center angles: 700=", round(center_angle(700)*10)/10,
         " 800=", round(center_angle(800)*10)/10,
         " 1000=", round(center_angle(1000)*10)/10,
         " 1150=", round(center_angle(1150)*10)/10,
         " 1300=", round(center_angle(1300)*10)/10,
         " 1400=", round(center_angle(1400)*10)/10, " deg"));
assert(clip_z_bot > servo_screw_top_z, "clip_z_bot must clear mounting screw heads!");
assert(clip_z_top < arm_bottom_z - 1.5, "clip_z_top must clear underside of magnet arm!");
assert(dovetail_h < deck_h - 1.0, "deck_h must leave >= 1.0 mm solid skin above dovetail channel!");
assert(plate_edge_x <= servo_x_min, "plate_edge_overhang must be >= 0!");

// ============================================================================
// 2D Helpers
// ============================================================================
module sector_arc(r_in, r_out, a0, a1, steps = 72) {
    pts_out = [for (i = [0 : steps]) pol(r_out, a0 + (a1 - a0) * i / steps)];
    pts_in  = [for (i = [steps : -1 : 0]) pol(r_in, a0 + (a1 - a0) * i / steps)];
    polygon(concat(pts_out, pts_in));
}

// Straight line segment centered at (x, y) with angle a (deg down from -X), length, width
module line_seg_2d(p0, p1, w) {
    hull() {
        translate(p0) circle(d = w, $fn = 16);
        translate(p1) circle(d = w, $fn = 16);
    }
}

// Exact tangent ray matching the straight TOP/LEADING edge of the teardrop arm.
// For angle th_e = edge_angle(us), outward normal perpendicular to d is:
//   n  = (-sin(th_e),  cos(th_e))   [dot(n, d) == 0]
//   P0 = arm_pivot_r * n
// Direction pointing left-down along the arm edge is:
//   d  = (-cos(th_e), -sin(th_e))
module leading_edge_ray_2d(us, w, len_start = -4.0, len_end = rim_r_in - 0.6) {
    th_e = edge_angle(us);
    p0 = [-arm_pivot_r * sin(th_e), arm_pivot_r * cos(th_e)];
    d  = [-cos(th_e), -sin(th_e)];
    line_seg_2d(p0 + len_start * d, p0 + len_end * d, w);
}

// Radial line along the arm centerline angle (used for outer ticks & rim notches)
module center_radial_2d(us, r0, r1, w) {
    a = center_angle(us);
    line_seg_2d(pol(r0, a), pol(r1, a), w);
}

// Triangular V-notch pointing outward (+r) at centerline angle for bezel rim
module rim_v_notch_2d(us, width, depth) {
    a = center_angle(us);
    // Build in local frame where +X points radially outward from pivot
    rotate(180 + a)
        translate([rim_r_in - 0.5, 0])
            polygon([[0, -width/2], [depth + 0.5, 0], [0, width/2]]);
}

// Base silhouette of the lower gauge deck (clipped strictly to x <= spine_x_in)
module gauge_deck_2d() {
    // Upper corner wraps smoothly into the C-clip spine; lower edge clears far ear
    a0 = deck_ang_min;
    a1 = deck_ang_max;
    steps = 80;
    outer_pts = [for (i = [0 : steps]) pol(deck_r_out, a0 + (a1 - a0) * i / steps)];

    // Compute exact top-left and bottom-right attachment points to the backing plate edge
    p_top_plate = [cleat_x_in, deck_top_y];
    p_top_spine = [spine_x_in, clip_y_near + clip_wall];
    p_bot_spine = [spine_x_in, clip_y_far - clip_wall];
    p_bot_plate = [cleat_x_in, clip_y_far - clip_wall];
    p_bot_clear = [cleat_x_in, -42.0];

    // Keep spine outer edge strictly >= cleat_x_in so dovetail never cuts the spine
    spine_x_clamp = max(spine_x_out, cleat_x_in);
    // Smooth chamfered outer boundary connected cleanly back to servo spine
    intersection() {
        union() {
            // Sweeping fan sector covering full arc from near spine out to deck_r_out
            polygon(concat(
                [
                    [spine_x_in, clip_y_near],
                    [cleat_x_in, deck_top_y],
                    pol(deck_r_out, a0)
                ],
                outer_pts,
                [
                    pol(deck_r_out, a1),
                    [cleat_x_in, -42.0],
                    [spine_x_in, clip_y_far]
                ]
            ));
            // Solid bridge along the servo -X wall (spine base footprint)
            translate([spine_x_clamp, clip_y_far - clip_wall])
                square([spine_x_in - spine_x_clamp + 0.01,
                        (clip_y_near + clip_wall) - (clip_y_far - clip_wall)]);
            // Small flat shoulder joining top of spine to cleat entry corner
            translate([cleat_x_in - 2.0, clip_y_near])
                square([spine_x_in - (cleat_x_in - 2.0), deck_top_y - clip_y_near]);
        }
        // Keep everything strictly left of the servo -X wall; outside the servo
        // body Y-span keep everything strictly left of plate_edge_x so mounting
        // ears & wires have total clearance.
        union() {
            translate([-120, clip_y_far - clip_wall])
                square([120 + spine_x_in,
                        (clip_y_near + clip_wall) - (clip_y_far - clip_wall)]);
            translate([-120, -120])
                square([120 + cleat_x_in, 240]);
        }
    }
}

// Clip helper: restricts 2D leading-edge lines to inside the gauge deck (with 1mm inset)
module deck_inner_mask_2d() {
    offset(delta = -1.2)
        intersection() {
            gauge_deck_2d();
            circle(r = rim_r_in - 0.5);
        }
}

// ============================================================================
// Marks & Labels (2D relief masks)
// ============================================================================
function is_in_list(val, lst) = len([for (x = lst) if (abs(x - val) < 0.01) 1]) > 0;

module deck_marks_2d() {
    // 1. Leading-edge tangent lines (exact match to wood block straight-edge sighting)
    intersection() {
        deck_inner_mask_2d();
        union() {
            for (us = [arc_min_us : fine_tick_us : arc_max_us]) {
                if (is_in_list(us, major_positions)) {
                    leading_edge_ray_2d(us, 1.05, -2.0, rim_r_in - 0.5);
                } else if (us % mid_tick_us == 0) {
                    leading_edge_ray_2d(us, 0.75, 29.0, rim_r_in - 0.5);
                } else {
                    leading_edge_ray_2d(us, 0.55, 35.0, rim_r_in - 0.5);
                }
            }
        }
    }

    // 2. Subtle reference arc on deck near outer tangent edge (frames tick lengths)
    intersection() {
        gauge_deck_2d();
        sector_arc(rim_r_in - 1.6, rim_r_in - 1.0, rim_ang_min, rim_ang_max, 80);
    }

    // 3. Outer apron label text (radial along each centerline ray for instant alignment)
    label_r = rim_r_out + label_apron_w * 0.56;
    for (us = major_positions) {
        a = center_angle(us);
        translate(pol(label_r, a))
            rotate(a)
                text(str(us), size = 4.2, font = "Liberation Sans:style=Bold",
                     halign = "center", valign = "center");
    }
    for (us = end_positions) {
        a = center_angle(us);
        translate(pol(label_r, a))
            rotate(a)
                text(str(us), size = 3.4, font = "Liberation Sans:style=Bold",
                     halign = "center", valign = "center");
    }

    // 4. Compact legend tucked cleanly above the 700 us leading-edge line (zero overlap)
    translate([-30.0, 24.0])
        text("EDGE LINE  ·  25 us/tick", size = 2.2, font = "Liberation Sans:style=Bold",
             halign = "center", valign = "center");
    // Secondary model stamp in the clear lower triangle below 1300/1400 lines
    translate([-24.5, -26.5])
        rotate(90)
            text("HD-1201MG", size = 2.4, font = "Liberation Sans:style=Bold",
                 halign = "center", valign = "center");
}

// ============================================================================
// C-Clip Servo Harness
// ============================================================================
module c_clip_jaw_2d(is_near = true) {
    s = is_near ? 1 : -1;
    y_in = is_near ? clip_y_near : clip_y_far;
    y_out = y_in + s * clip_wall;
    y_min_arm = min(y_in, y_out);

    // Side arm running from spine across the short vertical face of the servo
    translate([spine_x_out, y_min_arm])
        square([clip_x_rear + clip_wall - spine_x_out, clip_wall]);

    // Rear corner hook wrapping inward along the servo +X long face
    y_tip = y_in - s * jaw_wrap_y;
    y_min_jaw = min(y_in, y_tip);
    translate([clip_x_rear, y_min_jaw])
        square([clip_wall, abs(y_in - y_tip)]);

    // Small inward snap-retention bump with lead-in chamfer (at tip of jaw)
    polygon([
        [clip_x_rear, y_tip],
        [clip_x_rear - jaw_bump, y_tip + s * 1.4],
        [clip_x_rear, y_tip + s * 2.8]
    ]);

    // Flared finger-release tab on outer edge for easy tool-free removal
    tab_y0 = min(y_tip, y_tip + s * 3.0);
    hull() {
        translate([clip_x_rear + clip_wall - 0.1, tab_y0])
            square([0.2, 3.0]);
        translate([clip_x_rear + clip_wall + jaw_tab_x, y_tip + (is_near ? 0.5 : -2.0)])
            square([0.1, 1.5]);
    }
}

module servo_harness_3d() {
    // 1. Solid vertical spine along servo -X long wall (z = 0..clip_z_top)
    //    Rests flat on backing plate at z = 0; anchors both wrap-around arms.
    translate([spine_x_out, clip_y_far - clip_wall, 0])
        cube([spine_x_in - spine_x_out,
              (clip_y_near + clip_wall) - (clip_y_far - clip_wall),
              clip_z_top]);

    // 2. Two compliant wrap-around C-clip arms at z = clip_z_bot..clip_z_top
    //    (elevated cleanly above mounting tabs & button-head screws, well below arm)
    translate([0, 0, clip_z_bot])
        linear_extrude(height = clip_z_top - clip_z_bot) {
            c_clip_jaw_2d(is_near = true);
            c_clip_jaw_2d(is_near = false);
        }

    // 3. Subtle chamfered lead-in fillet on top/bottom inner corners of spine
    //    is implicit; add vertical gusset ribs connecting spine into gauge deck
    for (gy = [clip_y_far + 3.0, -10.0, clip_y_near - 3.0]) {
        hull() {
            translate([spine_x_out - 0.2, gy - 1.2, deck_h - 0.1])
                cube([0.4, 2.4, clip_z_top - deck_h + 0.1]);
            translate([spine_x_out - 4.8, gy - 1.2, deck_h - 0.1])
                cube([0.4, 2.4, 0.2]);
        }
    }
}

// ============================================================================
// Raised Outer Curved Bezel Rim (Zero-Parallax Tip Sight)
// ============================================================================
module outer_bezel_rim_3d() {
    difference() {
        union() {
            // Curved vertical wall rising flush with top surface of magnet arm
            translate([0, 0, deck_h - 0.1])
                linear_extrude(height = rim_top_z - deck_h + 0.1)
                    sector_arc(rim_r_in, rim_r_out, rim_ang_min, rim_ang_max, 96);

            // External triangular gusset ribs tucked between label positions
            for (us = gusset_angles_us) {
                a = center_angle(us);
                rotate(180 + a)
                    translate([rim_r_out - 0.2, -1.1, deck_h - 0.1])
                        rotate([90, 0, 0])
                            translate([0, 0, -2.2])
                                linear_extrude(height = 2.2)
                                    polygon([
                                        [0, 0],
                                        [label_apron_w - 3.5, 0],
                                        [0, rim_top_z - deck_h - 2.0]
                                    ]);
            }
        }

        // Crisp radial V-notches & ticks cut into the inner face and top edge
        for (us = [arc_min_us : fine_tick_us : arc_max_us]) {
            if (is_in_list(us, major_positions)) {
                // Deep full-sight V-notch on top half + full-height inner slot
                translate([0, 0, rim_top_z - 7.5])
                    linear_extrude(height = 8.0)
                        rim_v_notch_2d(us, 2.6, 1.8);
                translate([0, 0, deck_h + 2.0])
                    linear_extrude(height = rim_top_z)
                        center_radial_2d(us, rim_r_in - 1.0, rim_r_in + 1.0, 1.15);
                // Top-surface major tick bar spanning full rim wall thickness
                translate([0, 0, rim_top_z - 0.9])
                    linear_extrude(height = 1.2)
                        center_radial_2d(us, rim_r_in - 0.5, rim_r_out + 0.4, 1.2);
            } else if (us % mid_tick_us == 0) {
                // Medium tick notch across inner half of bezel top
                translate([0, 0, rim_top_z - 3.0])
                    linear_extrude(height = 3.5)
                        rim_v_notch_2d(us, 1.6, 1.1);
                translate([0, 0, rim_top_z - 0.8])
                    linear_extrude(height = 1.1)
                        center_radial_2d(us, rim_r_in - 0.5, rim_r_out - 0.5, 0.85);
            } else {
                // Fine 25 us micro-tick notch right at the inner zero-parallax edge
                translate([0, 0, rim_top_z - 1.8])
                    linear_extrude(height = 2.2)
                        rim_v_notch_2d(us, 1.05, 0.75);
                translate([0, 0, rim_top_z - 0.7])
                    linear_extrude(height = 1.0)
                        center_radial_2d(us, rim_r_in - 0.5, rim_r_in + 2.0, 0.65);
            }
        }
    }
}

// ============================================================================
// Slide-in Backing-Plate Registration Cleat & Matching Deck Dovetail Channel
// ============================================================================
// Flat-backed half-dovetail: +X face at x = cleat_x_in is one continuous dead
// flat plane, so the cleat slides into the gauge deck from the open +Y edge
// down to cleat_y_stop AND prints 100% flat on z = 0 with zero supports.
// Local 2D cross-section sits in (x - cleat_x_in, z):
module half_dovetail_profile_2d(clearance = 0) {
    // At z = 0: width is cleat_wall (+ 2*clearance on -X side)
    // At z = dovetail_h: flares inward (-X) by dovetail_flare so vertical load locks
    // Keep +X face pinned at x = 0 (cleat_x_in) so the servo spine is NEVER cut.
    x_r = 0.0;
    x_l_bot = -(cleat_wall + 2 * clearance);
    x_l_top = -(cleat_wall + dovetail_flare + 2 * clearance);
    h = dovetail_h + clearance;
    polygon([
        [x_l_bot, -0.05],
        [x_r,     -0.05],
        [x_r,      h],
        [x_l_top,  h]
    ]);
}

module dovetail_channel_cutout() {
    // Runs straight along Y from cleat_y_stop out past the open +Y deck edge
    chan_len = (deck_top_y + 2.0) - cleat_y_stop;
    // Note: rotate([90,0,0]) maps local (x, y) -> world (+x, 0, +y) and extrudes toward -Y
    translate([cleat_x_in, deck_top_y + 2.0, 0])
        rotate([90, 0, 0])
            linear_extrude(height = chan_len)
                half_dovetail_profile_2d(dovetail_clear);
}

// Cleat in ASSEMBLED position (relative to origin)
module cleat_assembled_3d() {
    // Top half-dovetail tongue sitting inside deck channel (z = 0..dovetail_h)
    translate([cleat_x_in, cleat_y_stop + cleat_len, 0])
        rotate([90, 0, 0])
            linear_extrude(height = cleat_len)
                half_dovetail_profile_2d(0);

    // Tiny chamfered lead-in on -Y nose for effortless channel entry
    hull() {
        translate([cleat_x_in - cleat_wall, cleat_y_stop + 1.0, -plate_thickness])
            cube([cleat_wall, 0.2, plate_thickness + 0.05]);
        translate([cleat_x_in - cleat_wall + 0.4, cleat_y_stop, -plate_thickness + 0.3])
            cube([cleat_wall - 0.4, 0.2, plate_thickness - 0.3]);
    }
    // Lower registration lip hanging straight down along backing plate -X edge
    translate([cleat_x_in - cleat_wall, cleat_y_stop + 1.0, -plate_thickness])
        cube([cleat_wall, cleat_len - 1.0, plate_thickness + 0.05]);

    // Small thumb-stop tab at +Y end (easy tool-free insertion & removal)
    translate([cleat_x_in - cleat_wall - 1.2, cleat_y_stop + cleat_len - 4.0, -plate_thickness])
        cube([1.25, 4.0, plate_thickness]);
}

// Cleat laid DEAD FLAT on its +X registration face at z = 0 (zero supports!)
module cleat_printable_3d() {
    // rotate([0, 90, 0]) maps local (+X, +Y, +Z) -> world (-Z, +Y, +X)
    // so after shifting x by -cleat_x_in, the flat +X face sits at z = 0
    // and the dovetail + lip extend upward into +Z!
    rotate([0, 90, 0])
        translate([-cleat_x_in, -(cleat_y_stop + cleat_len / 2), 0])
            cleat_assembled_3d();
}

// ============================================================================
// Main Jig Body (Deck + Marks + Harness + Outer Zero-Parallax Bezel)
// ============================================================================
module main_jig_3d() {
    difference() {
        union() {
            // Flat lower gauge deck (z = 0..deck_h)
            linear_extrude(height = deck_h)
                gauge_deck_2d();

            // Raised markings if user selects embossed style
            if (label_style == "embossed") {
                translate([0, 0, deck_h - 0.05])
                    linear_extrude(height = relief_depth + 0.05)
                        deck_marks_2d();
            }

            // Side-loading C-clip harness wrapping upper servo body
            servo_harness_3d();

            // Raised outer zero-parallax curved bezel rim & gussets
            outer_bezel_rim_3d();
        }

        // Debossed markings & radial edge lines (default; safe & ink-fillable)
        if (label_style == "debossed") {
            translate([0, 0, deck_h - relief_depth])
                linear_extrude(height = relief_depth + 0.2)
                    deck_marks_2d();
        }

        // Slide-in dovetail channel under gauge deck for backing-plate cleat
        dovetail_channel_cutout();

        // Keep servo body pocket completely clear (safety trim)
        translate([servo_x_min - servo_fit_clear, servo_y_min - servo_fit_clear, -0.5])
            cube([servo_w + 2*servo_fit_clear, servo_l + 2*servo_fit_clear, rim_top_z + 1.0]);
    }
}

// ============================================================================
// Preview Ghosts (Non-Printed Reference Geometry)
// ============================================================================
module ghost_servo_and_plate() {
    // Backing plate (simplified black rectangle with edge right at plate_edge_x)
    color([0.15, 0.15, 0.17, 0.55])
        difference() {
            translate([plate_edge_x, -48.0, -plate_thickness])
                cube([78.0, 82.0, plate_thickness]);
            // Cutout where servo body passes down through backing plate
            translate([servo_x_min - 0.4, servo_y_min - 0.4, -plate_thickness - 0.5])
                cube([servo_w + 0.8, servo_l + 0.8, plate_thickness + 1.0]);
        }

    // Power HD 1201MG servo body (total height ~39.5 mm)
    color([0.12, 0.12, 0.14, 0.85]) {
        translate([servo_x_min, servo_y_min, servo_case_top_z - 39.5])
            cube([servo_w, servo_l, 39.5]);
        // Mounting tabs sitting flush on z = 0
        translate([servo_x_min, servo_y_max, 0])
            cube([servo_w, servo_tab_overhang, servo_tab_h]);
        translate([servo_x_min, servo_y_min - servo_tab_overhang, 0])
            cube([servo_w, servo_tab_overhang, servo_tab_h]);
    }

    // Output shaft spline boss rising from servo case to magnet arm
    color([0.35, 0.35, 0.38, 0.9])
        cylinder(d = 12.0, h = arm_bottom_z);

    // M3 button-head mounting screws on tabs (worst-case height check!)
    color([0.78, 0.80, 0.84, 0.95]) {
        for (sy = [servo_y_max + 4.4, servo_y_min - 4.4]) {
            for (sx = [-5.0, 5.0]) {
                translate([sx, sy, servo_tab_h])
                    cylinder(d = 5.6, h = servo_screw_top_z - servo_tab_h);
            }
        }
    }
}

module ghost_magnet_arm(us) {
    a = center_angle(us);
    rotate(a) {
        color([0.16, 0.18, 0.22, 0.62])
            difference() {
                translate([0, 0, arm_bottom_z])
                    linear_extrude(height = arm_top_z - arm_bottom_z)
                        hull() {
                            circle(r = arm_pivot_r);
                            translate([-arm_center_dist, 0])
                                circle(r = arm_mag_r);
                        }
                // Center screw hole
                translate([0, 0, arm_bottom_z - 0.5])
                    cylinder(d = 7.0, h = arm_top_z - arm_bottom_z + 1.0);
                // Magnet pocket recess
                translate([-arm_center_dist, 0, arm_top_z - 2.0])
                    cylinder(d = magnet_dia, h = 2.5);
            }
        // Silver 1.0" neodymium disc magnet
        color([0.82, 0.84, 0.88, 0.85])
            translate([-arm_center_dist, 0, arm_top_z - 1.9])
                cylinder(d = magnet_dia - 0.2, h = 1.6);
    }
}

// ============================================================================
// Top-Level Dispatch
// ============================================================================
if (part == "main") {
    main_jig_3d();
} else if (part == "cleat") {
    cleat_printable_3d();
} else if (part == "both") {
    color([0.95, 0.58, 0.12])
        main_jig_3d();
    color([0.22, 0.72, 0.86])
        translate([34, -18, 0])
            cleat_printable_3d();
} else if (part == "preview_assembled") {
    color([0.95, 0.58, 0.12])
        main_jig_3d();
    color([0.22, 0.72, 0.86])
        cleat_assembled_3d();
    ghost_servo_and_plate();
    ghost_magnet_arm(preview_arm_us);
}
