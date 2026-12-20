// ============================================================================
// Inside Ride e-Motion Magnet Calibration Jig v2 (Power HD 1201MG Servo)
// ============================================================================
// Tabletop, zero-support, hands-free calibration stand that replaces the
// hand-held wood block (data/photos/IMG_20150414_181524.jpg) and fixes the
// stability, parallax, legibility, and wall-obstruction issues seen in v1:
//
//   1. Rock-solid full-body servo cradle: sits dead flat on the workbench.
//      All four lower servo body faces sit snugly inside a deep vertical
//      pocket (with a full-height open-top, open-bottom U-channel on the +Y
//      / "800" side so the servo wire & strain-relief boot drop straight down
//      without threading the connector or grommet), the black backing plate
//      rests level on a rear support shelf, and a full-height vertical wall
//      backs snugly against the exposed upper -X face of the servo body.
//      No cantilevered C-clip, no droop, no slide-in cleat required.
//   2. Zero-parallax flat deck snug under the magnet arm: the completely flat
//      top calibration surface sits arm_deck_gap (0.6 mm) below the bottom of
//      the magnet arm — matching how the original wood block worked, with no
//      outer circular wall or gusset ribs in the way.
//   3. Bold, uncluttered scale & large readable labels: defaults to 50 us
//      ticks (switchable to 100 us) with wide full-length tangent lines for
//      800, 1000, 1150, 1300 us and large 6.5 mm bold numbers placed directly
//      along each leading-edge ray beyond the sweeping arm tip (so the arm
//      never covers the label!).
//   4. Updated servo sweep measured directly from small-magnet-800/1150/1300:
//      edge_angle_800 = 0.5 deg, deg_per_us = 0.0785 deg/us (within +/-0.3 deg
//      across all three reference photos). Still fully parametric.
//   5. 100% zero-support, single-part print: flat base sits directly on the
//      build plate with <= 45 deg chamfered transitions everywhere. Default
//      embossed style supports a single filament color change at the last
//      3 layers for razor-sharp high-contrast lines and numbers.
//
// Coordinate frame (top-down view matching magnet-calibration-2.jpg):
//   Origin (0, 0, 0): servo output shaft centerline, top of backing plate.
//   +X : right (into the black backing plate)
//   -X : left  (over the gauge deck)
//   +Y : up    (toward chamfered plate corner & near mounting ear)
//   -Y : down  (toward long servo body, 1201MG label & far mounting ear)
//   +Z : up    (away from backing plate toward magnet arm)
//
// Print layout (part parameter):
//   "main"              : single zero-support printable stand seated at z = 0
//   "preview_assembled" : assembled view with translucent ghost servo, backing
//                         plate, and teardrop magnet arm at preview_arm_us
//
// Compatibility: OpenSCAD 2021.01+
// ============================================================================

/* [Render / Export Mode] */
// Which geometry to generate
part = "preview_assembled"; // [main, preview_assembled]

// Magnet arm angle (us) shown only when part == "preview_assembled"
preview_arm_us = 1150; // [700:50:1400]

// Label & line relief style ("embossed" enables 1-swap 2-color printing!)
label_style = "embossed"; // [embossed, debossed]

// Relief height (embossed) or groove depth (debossed); 0.6 mm = 3 layers @ 0.2
relief_depth = 0.6;

/* [Scale & Legibility] */
// Tick spacing on the gauge deck (100 = ultra-clean; 50 = adds short half ticks)
tick_step_us = 50; // [50, 100]

// Show small labels at the outer ends (700 & 1400)
show_end_labels = true;

// Lowest and highest marks on the gauge arc (us)
arc_min_us = 700;
arc_max_us = 1400;

// Core bold labeled positions (full-length thick tangent lines + large numbers)
major_positions = [800, 1000, 1150, 1300];

// End-cap reference labels
end_positions = [700, 1400];

/* [Calibration Sweep (Measured from small-magnet-800/1150/1300.jpg)] */
// Servo travel sensitivity (deg per microsecond; ~0.0785 = 78.5 deg / 1000 us)
deg_per_us = 0.0785;
// Straight leading-edge angle at 800 us (deg downward/CCW from horizontal -X)
edge_angle_800 = 0.5;

/* [Servo — Power HD 1201MG (Verify w/ Calipers)] */
// Body width across the two long vertical faces (X)
servo_w = 20.5;
// Body length between the two short vertical faces (Y)
servo_l = 40.7;
// Output shaft center offset from the NEAR (+Y) body short face
servo_shaft_from_near = 10.25;
// Top face of servo plastic case above backing plate top (z = 0)
servo_case_top_z = 12.2;
// Total servo case height (case top down to bottom lid, excluding shaft)
servo_total_h = 39.5;
// Mounting tab thickness sitting on top of backing plate (z = 0..tab_h)
servo_tab_h = 2.5;
// Mounting tab overhang past each short body face (for preview ghost)
servo_tab_overhang = 7.5;
// Distance from servo short face to mounting screw centers
servo_screw_offset_y = 4.4;
// Button-head mounting screw top above backing plate (z = 0)
servo_screw_top_z = 5.0;
// Slip clearance around servo body walls inside the cradle pocket
servo_fit_clear = 0.30;

/* [Backing Plate Registration] */
// Distance from servo -X body face to vertical -X edge of black backing plate
plate_edge_overhang = 2.5;
// Thickness of black backing plate (sits at z = -plate_thickness..0)
plate_thickness = 3.2;
// Slip clearance between plate-slot wall and backing plate -X edge
plate_fit_clear = 0.20;
// Clearance above backing plate top before the 45-deg step inward to servo wall
plate_slot_top_clear = 0.50;

/* [Teardrop Magnet Arm (From servo-arm.jpg Sketch: 55 mm x 22 mm / 33 mm)] */
// Center-to-center distance from servo shaft to magnet center
// (10 mm back-to-pivot + 28.5 mm c2c + 16.5 mm magnet R = 55.0 mm total)
arm_center_dist = 28.5;
// Outer radius at pivot end (22 mm wide / 2; sets tangent offset of leading edge)
arm_pivot_r = 11.0;
// Outer radius at magnet end (33 mm widest / 2; preview ghost & arm sweep)
arm_mag_r = 16.5;
// Magnet disc diameter (preview ghost only; 3/4 in disc fits 33 mm pocket)
magnet_dia = 19.05;
// Height of bottom surface of magnet arm above backing plate top (z = 0)
arm_bottom_z = 13.5;
// Height of top surface of magnet arm above backing plate top (z = 0)
arm_top_z = 24.5;
// Air gap between bottom of magnet arm and highest calibration feature
arm_deck_gap = 0.6;

/* [Stand & Gauge Deck Structure] */
// Vertical space under nominal servo bottom (clears wire bend & ensures the
// backing plate always seats cleanly on its shelf even if servo height varies)
servo_bottom_clear = 4.0;
// Wall thickness around lower servo pocket (+Y / -Y stay <= 2.4 mm to clear M3)
pocket_wall_x = 3.2;
pocket_wall_y = 2.2;
// Rear support shelf extension under the black backing plate (+X past pocket)
rear_shelf_len = 18.0;
// Which short face gets the full-height drop-in wire U-channel
// ("800" = +Y shaft/near side, matching all calibration photos!)
wire_slot_side = "800"; // [800, 1400, both]
// Width of open-top, open-bottom wire U-channel (boot is ~6.8 mm wide)
wire_slot_w = 13.0;
// Solid vertical lip thickness around the top perimeter of the gauge deck
deck_rim_h = 4.5;
// Radial length of tangent lines from pivot tangent (extends ~8.4 mm past 45 mm tip)
line_end_t = 52.0;
// Radial offset along leading-edge ray to center of bold major labels
label_t = 63.0;
// Outer radius of the flat gauge deck fan (measured from shaft center)
deck_r_out = 76.0;
// Corner rounding radius on the flat gauge deck outer silhouette
deck_corner_r = 4.0;

/* [Mesh Resolution] */
$fn = 96;

// ============================================================================
// Derived Geometry Constants
// ============================================================================
servo_x_min   = -servo_w / 2;                              // -10.25
servo_x_max   =  servo_w / 2;                              // +10.25
servo_y_max   =  servo_shaft_from_near;                    // +10.25 (near ear)
servo_y_min   =  servo_shaft_from_near - servo_l;          // -30.45 (far ear)
servo_bot_z   =  servo_case_top_z - servo_total_h;         // -27.30

plate_edge_x  =  servo_x_min - plate_edge_overhang;        // -12.75
plate_bot_z   = -plate_thickness;                          // -3.20

// Cradle pocket inner faces (lower body, z = base_z..plate_bot_z)
pkt_x_min     =  servo_x_min - servo_fit_clear;            // -10.55
pkt_x_max     =  servo_x_max + servo_fit_clear;            // +10.55
pkt_y_min     =  servo_y_min - servo_fit_clear;            // -30.75
pkt_y_max     =  servo_y_max + servo_fit_clear;            // +10.55

// Plate-edge slot inner face (z = plate_bot_z..plate_slot_top_z)
slot_x_in     =  plate_edge_x - plate_fit_clear;           // -12.95
slot_z_top    =  plate_slot_top_clear;                     // +0.50
// Exact 45-degree inward chamfer height returning from slot_x_in to pkt_x_min
chamfer_dx    =  pkt_x_min - slot_x_in;                    // +2.40
chamfer_z_top =  slot_z_top + chamfer_dx;                  // +2.90

// Tabletop base bottom Z (all geometry sits on or above base_z)
base_z        =  servo_bot_z - servo_bottom_clear;         // -29.80

// Calibration deck flat top face Z (keeps top of embossed text at arm - gap)
deck_surface_z = (label_style == "embossed")
    ? (arm_bottom_z - arm_deck_gap - relief_depth)         // 12.30 (lines @ 12.90)
    : (arm_bottom_z - arm_deck_gap);                       // 12.90 (flat @ 12.90)
deck_feature_top_z = (label_style == "embossed")
    ? (deck_surface_z + relief_depth)
    : deck_surface_z;

// Total stand height from tabletop to flat calibration deck
stand_h       =  deck_surface_z - base_z;                  // ~42.1 mm

// Outer X/Y bounds of lower servo cradle
cradle_x_max  =  pkt_x_max + pocket_wall_x + rear_shelf_len; // +31.75
cradle_y_min  =  pkt_y_min - pocket_wall_y;                // -32.95
cradle_y_max  =  pkt_y_max + pocket_wall_y;                // +12.75

// Exact leading-edge tangent angle mapping (deg downward/CCW from horizontal -X)
function edge_angle(us)   = edge_angle_800 + (us - 800) * deg_per_us;
function alpha_taper()    = asin((arm_mag_r - arm_pivot_r) / arm_center_dist);
function center_angle(us) = edge_angle(us) + alpha_taper();

// Polar helper measured downward/CCW from horizontal -X: 0 deg = (-1, 0), +90 = (0, -1)
function pol(r, deg) = [-r * cos(deg), -r * sin(deg)];

// Tangent-ray point at distance t along the straight leading edge of the arm
function lead_p0(th)    = [-arm_pivot_r * sin(th), arm_pivot_r * cos(th)];
function lead_dir(th)   = [-cos(th), -sin(th)];
function lead_pt(us, t) = lead_p0(edge_angle(us)) + t * lead_dir(edge_angle(us));

// Flat deck angular envelope covering all lines, bold labels & arm sweep margins
deck_ang_min  = edge_angle(arc_min_us) - 10.5;             // ~-17.8 deg
deck_ang_max  = edge_angle(arc_max_us) + 12.5;             // ~+60.0 deg

// Console verification summary
echo("=== Magnet Cal Jig v2 Summary ===");
echo(str("Stand base_z=", base_z, " mm, deck_surface_z=", deck_surface_z,
         " mm (feature top=", deck_feature_top_z, " mm, gap=",
         arm_bottom_z - deck_feature_top_z, " mm), total height=", stand_h, " mm"));
echo(str("Servo pocket X=[", pkt_x_min, ", ", pkt_x_max, "] Y=[", pkt_y_min, ", ", pkt_y_max, "]"));
echo(str("Plate edge X=", plate_edge_x, ", slot_x_in=", slot_x_in,
         ", 45-deg step ends Z=", chamfer_z_top, " mm"));
echo(str("Leading edge angles: 700=", round(edge_angle(700)*10)/10,
         " 800=", round(edge_angle(800)*10)/10,
         " 1000=", round(edge_angle(1000)*10)/10,
         " 1150=", round(edge_angle(1150)*10)/10,
         " 1300=", round(edge_angle(1300)*10)/10,
         " 1400=", round(edge_angle(1400)*10)/10, " deg"));
echo(str("100 us pitch @ r=60mm = ",
         round(60 * (100 * deg_per_us) * PI / 180 * 10)/10, " mm; 50 us pitch = ",
         round(60 * (50 * deg_per_us) * PI / 180 * 10)/10, " mm"));

assert(deck_feature_top_z <= arm_bottom_z - 0.25, "Deck features must clear magnet arm underside!");
assert(chamfer_z_top < deck_surface_z - 2.0, "Upper servo backing wall must have ample vertical height!");
assert(pocket_wall_y <= 2.4, "pocket_wall_y should stay <= 2.4 mm to clear M3 mounting screws!");
assert(plate_edge_overhang >= 0, "plate_edge_overhang must be >= 0!");

// ============================================================================
// 2D Helpers
// ============================================================================
function is_in_list(val, lst) = len([for (x = lst) if (abs(x - val) < 0.01) 1]) > 0;

module line_seg_2d(p0, p1, w) {
    hull() {
        translate(p0) circle(d = w, $fn = 20);
        translate(p1) circle(d = w, $fn = 20);
    }
}

module leading_edge_ray_2d(us, w, t_start, t_end) {
    line_seg_2d(lead_pt(us, t_start), lead_pt(us, t_end), w);
}

// Raw sweeping gauge fan silhouette on the left (-X) side of the servo.
// Note: Right (+X) edge is clipped strictly later per Z-zone so the deck
// hugs the servo body where safe and clears the backing plate + screws.
module deck_fan_raw_2d() {
    steps = 72;
    outer_pts = [
        for (i = [0 : steps])
            pol(deck_r_out, deck_ang_min + (deck_ang_max - deck_ang_min) * i / steps)
    ];
    p_top_ref = [pkt_x_min, max(pkt_y_max + 2.0, 28.0)];
    p_bot_ref = [pkt_x_min, min(pkt_y_min - 2.0, -48.0)];
    // Round only the outer perimeter smoothly while keeping the servo spine dead crisp
    intersection() {
        offset(r = deck_corner_r) offset(delta = -deck_corner_r)
            polygon(concat([p_top_ref], outer_pts, [p_bot_ref]));
        translate([-120, -120])
            square([120 + pkt_x_min, 240]);
    }
}

// Z-zone clip mask keeping the mounting tabs & button-head screws completely clear
// outside the servo body's Y-span (y > pkt_y_max or y < pkt_y_min).
module deck_servo_clip_2d(x_spine) {
    intersection() {
        deck_fan_raw_2d();
        union() {
            // Between the mounting ears, extend all the way to x_spine (backs servo)
            translate([-120, pkt_y_min])
                square([120 + x_spine, pkt_y_max - pkt_y_min]);
            // Outside the mounting ears, stay strictly left of the backing plate edge
            translate([-120, -120])
                square([120 + slot_x_in, 240]);
        }
    }
}

// Footprint for the flared tabletop pedestal base (guarantees <= 45 deg overhang!)
module deck_base_footprint_2d() {
    flare_h = max(0, (deck_surface_z - deck_rim_h) - base_z);
    // Keep a sturdy tabletop footprint even under the upper/lower arc margins
    intersection() {
        offset(delta = -flare_h) deck_servo_clip_2d(slot_x_in);
        translate([-120, -120]) square([120 + slot_x_in, 240]);
    }
}

// ============================================================================
// Gauge Markings & Large Unobstructed Labels (2D Relief Mask)
// ============================================================================
// Restrict thin reference arc strictly between 700 and 1400 leading rays
module deck_marks_clean_2d() {
    arc_r_ref = norm(lead_pt(1000, line_end_t));
    // Compute exact polar angles of the outer line tips at arc_min and arc_max
    p_lo = lead_pt(arc_min_us, line_end_t);
    p_hi = lead_pt(arc_max_us, line_end_t);
    a_lo = atan2(-p_lo[1], -p_lo[0]);
    a_hi = atan2(-p_hi[1], -p_hi[0]);

    union() {
        // Tick & major lines
        intersection() {
            offset(delta = -1.6) deck_servo_clip_2d(pkt_x_min);
            union() {
                for (us = [arc_min_us : tick_step_us : arc_max_us]) {
                    if (is_in_list(us, major_positions)) {
                        leading_edge_ray_2d(us, 1.7, 0.0, line_end_t);
                    } else if (us % 100 == 0) {
                        leading_edge_ray_2d(us, 1.15, 28.0, line_end_t);
                    } else {
                        leading_edge_ray_2d(us, 0.85, 40.0, line_end_t);
                    }
                }
            }
        }

        // Clean thin outer arc framing the tick tips (clipped to arc_min..arc_max)
        steps = 64;
        arc_pts_out = [for (i = [0 : steps]) pol(arc_r_ref + 0.55, a_lo + (a_hi - a_lo) * i / steps)];
        arc_pts_in  = [for (i = [steps : -1 : 0]) pol(arc_r_ref - 0.55, a_lo + (a_hi - a_lo) * i / steps)];
        polygon(concat(arc_pts_out, arc_pts_in));

        // Major labels directly along each leading-edge tangent ray
        for (us = major_positions) {
            th = edge_angle(us);
            translate(lead_pt(us, label_t))
                rotate(th)
                    text(str(us), size = 6.2, font = "Liberation Sans:style=Bold",
                         halign = "center", valign = "center");
        }

        // End labels (700 & 1400)
        if (show_end_labels) {
            for (us = end_positions) {
                if (!is_in_list(us, major_positions)) {
                    th = edge_angle(us);
                    translate(lead_pt(us, label_t - 0.5))
                        rotate(th)
                            text(str(us), size = 4.0, font = "Liberation Sans:style=Bold",
                                 halign = "center", valign = "center");
                }
            }
        }

        // Subtle top/bottom legends in open deck corners
        translate([-32.0, 23.0])
            text(str("EDGE  ·  ", tick_step_us, " us"),
                 size = 2.6, font = "Liberation Sans:style=Bold",
                 halign = "center", valign = "center");
        translate([-30.0, -40.5])
            rotate(edge_angle(1400))
                text("HD-1201MG  v2",
                     size = 2.6, font = "Liberation Sans:style=Bold",
                     halign = "center", valign = "center");
    }
}

// ============================================================================
// Solid Zero-Support Tabletop Stand & Full-Body Servo Cradle
// ============================================================================
module pedestal_and_deck_3d() {
    flare_z_top = deck_surface_z - deck_rim_h;

    // 1. Flat vertical top rim of the gauge deck (deck_rim_h thick)
    translate([0, 0, flare_z_top])
        linear_extrude(height = deck_rim_h)
            deck_servo_clip_2d(pkt_x_min);

    // 2. Smooth 45-degree flared pedestal under the outer gauge fan (zero supports!)
    //    Uses hull() of the trimmed deck profile at flare_z_top down to a sturdy
    //    flat tabletop base anchored right into the servo backing wall.
    hull() {
        translate([0, 0, flare_z_top])
            linear_extrude(height = 0.05)
                deck_servo_clip_2d(slot_x_in);
        translate([0, 0, base_z])
            linear_extrude(height = 0.05)
                union() {
                    deck_base_footprint_2d();
                    // Ensure solid flat footprint seamlessly connects to servo spine
                    translate([-36.0, cradle_y_min])
                        square([36.0 + slot_x_in, cradle_y_max - cradle_y_min]);
                }
    }

    // 3. Full-height servo -X backing wall (continuous flat datum against servo body)
    //    Lower zone (base_z..plate_bot_z): hugs lower servo -X face
    translate([slot_x_in - 4.0, cradle_y_min, base_z])
        cube([pkt_x_min - (slot_x_in - 4.0), cradle_y_max - cradle_y_min, plate_bot_z - base_z]);

    //    Upper zone (chamfer_z_top..deck_surface_z): hugs exposed upper servo -X face
    translate([slot_x_in - 4.0, pkt_y_min, chamfer_z_top])
        cube([pkt_x_min - (slot_x_in - 4.0), pkt_y_max - pkt_y_min, deck_surface_z - chamfer_z_top]);

    //    Exact 45-degree chamfer bridging from slot_x_in (at slot_z_top) back in to
    //    pkt_x_min (at chamfer_z_top) — 0 supports, 0 overhangs flatter than 45 deg!
    hull() {
        translate([slot_x_in - 4.0, pkt_y_min, slot_z_top])
            cube([4.0, pkt_y_max - pkt_y_min, 0.05]);
        translate([slot_x_in - 4.0, pkt_y_min, chamfer_z_top])
            cube([pkt_x_min - (slot_x_in - 4.0), pkt_y_max - pkt_y_min, 0.05]);
    }
}

module lower_servo_cradle_3d() {
    cradle_h = plate_bot_z - base_z;
    // Solid block spanning from -X backing wall to +X rear backing-plate shelf
    translate([slot_x_in - 0.1, cradle_y_min, base_z])
        cube([cradle_x_max - (slot_x_in - 0.1), cradle_y_max - cradle_y_min, cradle_h]);
}

module cradle_cutouts_3d() {
    // 1. Open-bottom rectangular servo lower-body pocket (drop-in slip fit)
    translate([pkt_x_min, pkt_y_min, base_z - 1.0])
        cube([pkt_x_max - pkt_x_min, pkt_y_max - pkt_y_min, (plate_bot_z - base_z) + 2.0]);

    // 2. Generous 45-deg lead-in chamfer around top rim of pocket for effortless drop-in
    lead_c = 0.85;
    hull() {
        translate([pkt_x_min, pkt_y_min, plate_bot_z - lead_c])
            cube([pkt_x_max - pkt_x_min, pkt_y_max - pkt_y_min, 0.05]);
        translate([pkt_x_min - lead_c, pkt_y_min - lead_c, plate_bot_z + 0.05])
            cube([(pkt_x_max - pkt_x_min) + 2 * lead_c,
                  (pkt_y_max - pkt_y_min) + 2 * lead_c, 0.05]);
    }

    // 3. Full-height open-top, open-bottom U-channel for the servo wire harness
    //    and strain-relief boot (default: +Y / "800" side, matching all photos).
    //    No bridge across the top or floor lip at the bottom, so the servo +
    //    plate drops straight down cleanly without threading the connector or
    //    rubber grommet through a closed slot!
    if (wire_slot_side == "800" || wire_slot_side == "both") {
        translate([-wire_slot_w / 2, pkt_y_max - 1.0, base_z - 1.0])
            cube([wire_slot_w, pocket_wall_y + 3.0, (plate_bot_z - base_z) + 2.0]);
    }
    if (wire_slot_side == "1400" || wire_slot_side == "both") {
        translate([-wire_slot_w / 2, cradle_y_min - 1.0, base_z - 1.0])
            cube([wire_slot_w, pocket_wall_y + 3.0, (plate_bot_z - base_z) + 2.0]);
    }

    // 4. Semicircular clearance notches behind M3 mounting screw positions (x = +/-5)
    //    on closed short wall(s) only; the open U-channel already clears screws!
    if (wire_slot_side != "800" && wire_slot_side != "both") {
        for (sx = [-5.0, 5.0]) {
            translate([sx, servo_y_max + servo_screw_offset_y, plate_bot_z - 8.0])
                cylinder(d = 4.4, h = 9.0, $fn = 32);
        }
    }
    if (wire_slot_side != "1400" && wire_slot_side != "both") {
        for (sx = [-5.0, 5.0]) {
            translate([sx, servo_y_min - servo_screw_offset_y, plate_bot_z - 8.0])
                cylinder(d = 4.4, h = 9.0, $fn = 32);
        }
    }

    // 5. Recessed thumb-grip bevel along the outer rear (+X) shelf edge so the
    //    backing plate can be lifted straight up easily
    translate([cradle_x_max - 4.0, (pkt_y_min + pkt_y_max) / 2 - 11.0, plate_bot_z - 2.0])
        cube([5.0, 22.0, 2.5]);

    // 6. Keep backing-plate vertical slot (-X edge) strictly clear from plate_bot_z..slot_z_top
    translate([slot_x_in, cradle_y_min - 1.0, plate_bot_z - 0.1])
        cube([pkt_x_max - slot_x_in + 1.0, (cradle_y_max - cradle_y_min) + 2.0,
              slot_z_top - plate_bot_z + 0.15]);

    // 7. Keep entire upper servo body & shaft region strictly clear (safety trim;
    //    +0.02 mm offset avoids coplanar Z-fighting with the backing wall face)
    translate([pkt_x_min + 0.02, pkt_y_min, chamfer_z_top - 0.05])
        cube([pkt_x_max - pkt_x_min + 40.0, pkt_y_max - pkt_y_min, arm_top_z + 10.0]);
}

// ============================================================================
// Complete Main Jig Body (in Assembled Frame, Bottom at z = base_z)
// ============================================================================
module main_jig_assembled_3d() {
    difference() {
        union() {
            pedestal_and_deck_3d();
            lower_servo_cradle_3d();

            // Raised embossed lines & big bold labels (1-swap 2-color friendly!)
            if (label_style == "embossed") {
                translate([0, 0, deck_surface_z - 0.05])
                    linear_extrude(height = relief_depth + 0.05)
                        deck_marks_clean_2d();
            }
        }

        // Subtract servo pocket, plate slot, wire slot, and screw clearances
        cradle_cutouts_3d();

        // Debossed grooves & numbers (alternative style; paint-pen / Sharpie friendly)
        if (label_style == "debossed") {
            translate([0, 0, deck_surface_z - relief_depth])
                linear_extrude(height = relief_depth + 0.2)
                    deck_marks_clean_2d();
        }
    }
}

// Printable version shifted cleanly so its flat tabletop base sits at z = 0
module main_jig_printable_3d() {
    translate([0, 0, -base_z])
        main_jig_assembled_3d();
}

// ============================================================================
// Preview Ghosts (Non-Printed Reference Hardware)
// ============================================================================
module ghost_servo_and_plate() {
    // Black backing plate (edge right at plate_edge_x, top face at z = 0)
    color([0.14, 0.14, 0.16, 0.55])
        difference() {
            translate([plate_edge_x, -48.0, plate_bot_z])
                cube([72.0, 78.0, plate_thickness]);
            // Cutout where servo body passes through plate
            translate([servo_x_min - 0.4, servo_y_min - 0.4, plate_bot_z - 0.5])
                cube([servo_w + 0.8, servo_l + 0.8, plate_thickness + 1.0]);
        }

    // Power HD 1201MG servo body
    color([0.10, 0.10, 0.12, 0.88]) {
        translate([servo_x_min, servo_y_min, servo_bot_z])
            cube([servo_w, servo_l, servo_total_h]);
        // Mounting tabs sitting flush on z = 0
        translate([servo_x_min, servo_y_max, 0])
            cube([servo_w, servo_tab_overhang, servo_tab_h]);
        translate([servo_x_min, servo_y_min - servo_tab_overhang, 0])
            cube([servo_w, servo_tab_overhang, servo_tab_h]);
    }

    // Servo strain-relief boot + 3-wire ribbon exiting bottom-center of +Y ("800") face
    color([0.18, 0.18, 0.20, 0.95])
        translate([-3.4, servo_y_max - 0.1, servo_bot_z + 1.5])
            cube([6.8, 4.6, 5.5]);
    color([0.90, 0.45, 0.10, 0.95])
        translate([-2.5, servo_y_max + 4.4, servo_bot_z + 2.5])
            cube([5.0, 12.0, 2.2]);

    // Output shaft spline boss rising from servo case to magnet arm
    color([0.35, 0.35, 0.38, 0.95])
        cylinder(d = 12.0, h = arm_bottom_z);

    // M3 button-head mounting screws (top + protruding thread check!)
    color([0.78, 0.80, 0.84, 0.95]) {
        for (sy = [servo_y_max + servo_screw_offset_y, servo_y_min - servo_screw_offset_y]) {
            for (sx = [-5.0, 5.0]) {
                translate([sx, sy, servo_tab_h])
                    cylinder(d = 5.6, h = servo_screw_top_z - servo_tab_h);
                translate([sx, sy, plate_bot_z - 3.5])
                    cylinder(d = 3.0, h = 3.5 + plate_thickness);
            }
        }
    }
}

module ghost_magnet_arm(us) {
    a = center_angle(us);
    rotate(a) {
        color([0.16, 0.18, 0.22, 0.72])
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
        // Silver disc magnet
        color([0.82, 0.84, 0.88, 0.90])
            translate([-arm_center_dist, 0, arm_top_z - 1.9])
                cylinder(d = magnet_dia - 0.2, h = 1.6);
    }
}

// ============================================================================
// Top-Level Dispatch
// ============================================================================
if (part == "main") {
    main_jig_printable_3d();
} else if (part == "preview_assembled") {
    color([0.22, 0.24, 0.28])
        difference() {
            main_jig_assembled_3d();
            // Slightly trim embossed mask out of dark body color for clean contrast
            if (label_style == "embossed") {
                translate([0, 0, deck_surface_z])
                    linear_extrude(height = relief_depth + 0.5)
                        deck_marks_clean_2d();
            }
        }
    if (label_style == "embossed") {
        color([0.98, 0.98, 0.98])
            translate([0, 0, deck_surface_z - 0.02])
                linear_extrude(height = relief_depth + 0.02)
                    deck_marks_clean_2d();
    }
    ghost_servo_and_plate();
    ghost_magnet_arm(preview_arm_us);
}
