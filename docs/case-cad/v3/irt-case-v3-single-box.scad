// ============================================================================
// Inside Ride e-Motion IRT — v4: Single-Box Pre-Assembled 2-Bolt Enclosure
// ============================================================================
// Eliminates the rear battery pod entirely! Everything — PCB, DC jack, servo,
// OPB741WZ, AND the Tenergy 31004 battery (horizontal on-edge!) — fits inside
// ONE sleek front enclosure that ships pre-assembled and installs with 2 bolts.
//
// Fixed hardware preserved 100% unchanged:
//   - Anodized backing plate (91.5 x 66.0 / 80.0 x 3.0 mm, 37.7° CNC ramp)
//   - Power HD 1201MG servo + eccentric magnet arm (calibrated jig!)
//   - TT Electronics / OPTEK OPB741WZ reflective optical speed sensor
//   - Rev B 1215 PCB (MF-BIKE-v2-A_05-16A-14, 59.944 x 41.910 mm)
//   - Tenergy 31004 2S1P 18650 Li-ion battery (72 x 38 x 19.5 mm)
//
// Architecture:
//   1. NO REAR BOX — Behind the plate (Z = -29.5..-3.0) there is ONLY the
//      featherweight 1-piece spacer_bridge (two exact 26.5 mm posts joined by
//      a slim 4 mm rib tucked flush on the roller-frame side, 7.5 mm clear of
//      the servo) — or reuse the 2 stock spacers from spacers.jpg!
//   2. HORIZONTAL ON-EDGE BATTERY — Sits at X = [-8.5, 65.0], Y = [10.0, 30.6],
//      Z = [1.6, 40.4], cleanly BELOW Frame_Mid (Y_min = 32.0), ABOVE
//      Case_BL/BR screw heads (Y_max = 8.95), and LEFT of servo_div_x (68.2).
//      Slides straight out the left wall (-X) via a tiny tool-free snap door
//      — completely independent of the DC barrel jack (Y = 40.0) above it!
//   3. TRUE 2-BOLT CUSTOMER INSTALL — Horizontal Rev B PCB sits ABOVE Frame_Mid
//      (Y = 46.8..88.71) and LEFT of Frame_Top (X = 2.0..61.94). Both frame
//      bolts have straight-line front access through hollow tunnels capped with
//      flush snap-in bolt_plug covers. No exposed PCB, no wire stuffing!
//   4. FLUSH BOTTOM (case_y0 = 0.0) — Never drops below the metal plate.
//   5. ZERO BOLTS IN BATTERY BAY — All 4 plate-clamping bolts (Case_BL/TL/BR/TR)
//      are short internal #10 x 3/8" SHCS driven during factory assembly inside
//      main_body, stopping flush at Z = -3.0.
//   6. ULTRA-BRIGHT TOP LEDS (~4.2 mm!) — PCB sits right along the top edge.
//   7. SLEEK SCREWLESS FRONT FACE — front_cover locks onto main_body with a
//      1.8 mm alignment rabbet, dual bolt-tunnel centering collars, and 5
//      concealed internal snap-arms (with a subtle bottom-seam pry slot).
//
// Envelope vs prior designs:
//   - Outer width:  105.1 mm (X = -10.5..94.6; ~43 mm narrower than big-case!)
//   - Outer height:  92.5 mm main / 83.2 mm wing (~17 mm shorter than big-case!)
//   - Front depth:   43.6 mm (Z = 0..43.6; +12.6 mm vs v2, NO 26.5 mm rear box!)
//   - Behind plate:  ONLY 26.5 mm spacer_bridge posts (zero bulky rear pod!)
//
// Assembly Order:
//   FACTORY:
//     1. Fasten main_body onto fixed plate (with servo + arm + OPB741WZ) using
//        4 short SHCS bolts (#10 x 3/8" or M5 x 10 mm) at Case_BL/TL/BR/TR.
//     2. Install left-wall DC barrel jack (Y = 40.0, Z = 18.0).
//     3. Pre-load front_cover (button + Rev B PCB w/ 5x #2-56 x 3/16" SHCS),
//        plug in J1/J2/J4/J5 (route battery extension lead down into the
//        left-wall doorway wire-tuck bay X = -8.5..3.0), snap front_cover shut,
//        and press dual light_pipe (or Ø 3.0 mm clear acrylic rods) into top.
//     4. Plug in Tenergy 31004, tuck leads into left bay, slide pack straight
//        in +X, and click battery_door shut. Place spacer_bridge on the back
//        and ship with 2 frame bolts!
//   CUSTOMER:
//     1. Hold unit + spacer_bridge against roller-frame triangle and tighten
//        the 2 frame bolts straight through Frame_Mid & Frame_Top front tunnels.
//     2. Click in both flush bolt_plug caps. Done!
//
// See docs/case-cad/specs.md & docs/case-cad/case-bolts.md for measurements.
// ============================================================================

// ---------------------------- BUILD SELECTION -------------------------------
//   "assembly"      - Complete pre-assembled unit preview
//   "exploded"      - Factory + 2-bolt customer-install exploded view
//   "front_cover"   - Sleek logo faceplate + PCB standoffs + 5 snap-arms (logo down)
//   "main_body"     - Single housing tub + battery chute + bolt tunnels (back down)
//   "spacer_bridge" - Lightweight 26.5 mm twin spacer posts + slim rib (flat print)
//   "battery_door"  - Small tool-free left-wall snap door (outer face down)
//   "button"        - Captive SW1 plunger button (flange down)
//   "light_pipe"    - Ultra-short dual clear PETG LED light pipe (flat horizontal)
//   "bolt_plug"     - Flush snap-in cap for Frame_Mid/Frame_Top wells (print 2x)
//   "template"      - 2 mm quick-print fit-check template (print first!)
part = "assembly";

// ---------------------------- OPTIONS ---------------------------------------
show_logo         = true;
print_oriented    = true;    // Orient individual STLs flat for support-free printing
$fn               = 64;

// Visibility toggles (Window -> Customizer, preview only — never affects STLs)
show_cover        = true;
show_body         = true;
show_spacers      = true;
show_battery_door = true;
show_button       = true;
show_light_pipe   = true;
show_bolt_plugs   = true;
show_plate        = true;
show_pcb          = false;
show_battery      = true;
show_servo        = true;
show_sensor       = true;
show_magnet_arm   = true;
show_flywheel     = true;
show_frame_bolts  = true;
plate_alpha       = 0.35;
pcb_alpha         = 0.45;

// ---------------------------- PLATE, SPACERS & DRUM (FIXED!) ----------------
plate_len         = 91.5;
plate_h_rect      = 66.0;
plate_h_wing      = 80.0;
plate_thick       = 3.0;
spacer_len        = 26.5;    // Exact spacer height matching rear_pod fit-test
spacer_od         = 13.0;
spacer_bore_d     = 5.2;     // Frame mounting bolt clearance (~#10 / M5)
bridge_rib_w      = 5.0;     // Thin tie-rib joining the 2 spacer posts
bridge_rib_t      = 4.0;     // Frame side Z = -29.5..-25.5 (7.5 mm clear of servo!)

// Verified perpendicularly from servo-parked-calibration-jig.jpg (0.03% exact)
frame_mid_hole    = [43.6, 38.6];
frame_top_hole    = [71.6, 59.7];
plate_ramp_x0     = 54.5;    // True CNC ramp: [54.5, 66.0] -> [72.6, 80.0] (37.7°)
plate_ramp_x1     = 72.6;
plate_corner_r    = 3.0;
plate_holes = [
    [ 5.2,  4.7],            // Case_BL (true 56.5 x 56.5 mm square)
    [ 5.7, 61.4],            // Case_TL
    [61.8,  4.7],            // Case_BR
    [61.8, 61.4],            // Case_TR
];

// Flywheel / eddy-current drum arc (calibrated to reference-plate.jpg)
flywheel_dia       = 127.0;
flywheel_clearance = 3.0;
flywheel_width     = 52.0;
concave_r          = flywheel_dia / 2 + flywheel_clearance; // 66.5 mm
outer_waist_x      = 93.6;
fw_cy              = 55.0;
fw_cx              = outer_waist_x + concave_r;             // 160.1 mm
servo_wall_xo      = 94.6;   // Straight vertical outer wall (2.0 mm clear of drum at Y=55)
servo_wall_t       = 2.0;    // Inner wall X = 92.6 (+1.1 clear plate, +1.6 clear servo)
servo_arc_r        = fw_cx - servo_wall_xo;                 // 65.5 mm (C1 tangent at fw_cy)

// ---------------------------- ENVELOPE (SINGLE FRONT BOX, Y = 0.0!) ---------
wall               = 2.6;
bot_wall_t         = 2.0;    // Bottom wall Y = 0.0..2.0 (never drops below plate Y = 0!)
body_floor_t       = 1.6;    // Solid rear floor (seals PCB completely from behind!)
bat_z_clear        = 38.8;   // Z slot for 38.0 mm wide on-edge Tenergy 31004 (+0.8 slack)
pcb_standoff_h     = 2.6;    // Raised H1..H5 bosses -> true air gap behind PCB
pcb_thick          = 1.6;
front_wall_pcb     = 3.2;    // Sleek 3.2 mm front face (2.0 mm backing behind 1.2 mm logo!)
corner_r           = 7.0;
inner_fillet_r     = 6.0;
tip_round_r        = 4.0;
top_chamfer        = 6.5;

case_x0            = -10.5;  // Left ("back" / power jack & battery door) wall
case_y0            = 0.0;    // HARD CONSTRAINT: flush with bottom of plate!
case_y1_main       = 92.5;   // PCB sits cleanly above Frame_Mid tunnel!
case_y1_wing       = 83.2;   // Sleek low wing over OPB741WZ (no flaring horn!)
wing_ramp_x0       = 66.0;   // Clears PCB top-right corner [61.94, 88.71] by 2.95 mm inside
wing_ramp_x1       = 76.5;   // Slopes 41.5° down to wing height left of OPB741WZ (X=80)

// OPB741WZ reflective optical sensor opening (13.0 mm wide x 6.0 mm deep)
sensor_open_y0     = 64.0;
sensor_open_w      = 13.0;   // Y = 64.0..77.0
sensor_open_z      = 6.0;    // Z = 0.0..6.0

z_front_inner      = body_floor_t + bat_z_clear;            // 40.4 (main_body / front_cover seam!)
z_pcb_back         = z_front_inner - pcb_standoff_h;        // 37.8
z_pcb_comp         = z_pcb_back - pcb_thick;                // 36.2 (34.6 mm wire headroom above floor!)
case_z_end         = z_front_inner + front_wall_pcb;        // 43.6 (only +12.6 vs v2, ZERO rear box!)
z_led_center       = z_pcb_comp - 1.1;                      // 35.1 (inside main_body top wall!)

spacer_z_back      = -plate_thick - spacer_len;             // -29.5

// ---------------------------- 2-BOLT ACCESS TUNNELS -------------------------
// Direct straight-line front access to Frame_Mid [43.6, 38.6] & Frame_Top [71.6, 59.7]
tunnel_id          = 10.2;
tunnel_od          = 13.2;   // 1.5 mm tube wall; clears battery (30.6), PCB (46.8), & OPB741WZ!
tunnel_floor_h     = 4.0;    // Solid clamping shoulder against metal plate (Z = 0..4.0)
tunnel_collar_h    = 1.4;    // front_cover centering sleeve step (Z = 39.0..40.4)

plug_tol           = 0.15;
plug_cap_t         = 1.2;
plug_skirt_h       = 3.4;
plug_wall_t        = 1.2;

// ---------------------------- FACTORY PLATE FASTENERS -----------------------
// Short internal #10 x 3/8" SHCS (head OD 7.92 mm) clamping 5.0 mm boss -> ends at Z=-3.0!
// (Set case_screw_relief_d = 8.8 & tunnel_id = 9.8 if using metric M5 x 10 SHCS)
case_boss_h        = 5.0;
case_boss_d        = 9.2;
case_screw_d       = 5.3;
case_screw_relief_d = 8.4;

// ---------------------------- REV B 1215 PCB (HORIZONTAL ABOVE Frame_Mid!) --
pcb_w              = 59.944;
pcb_h              = 41.910;
pcb_x0             = 2.0;    // X = [2.00, 61.94]; clears Frame_Top OD (65.0) by 3.06 mm!
pcb_y0             = 46.8;   // Y = [46.80, 88.71]; clears Frame_Mid OD (45.2) by 1.60 mm!
pcb_mount_holes = [
    [57.404,  2.540], // H1
    [19.160,  2.720], // H2 (phys Rev B 1215)
    [ 4.350, 19.230], // H3 (phys Rev B 1215)
    [ 2.540, 39.370], // H4
    [55.400, 38.900], // H5 (phys Rev B 1215)
];
pcb_mount_mode     = "pilot"; // "pilot" (#2-56 self-tap) or "insert" (heat-set brass)
pcb_screw_len      = 7.0;     // #2-56 x 3/16" SHCS (6.94 mm total)
pcb_pilot_d        = 2.10;
pcb_insert_d       = 3.2;
pcb_boss_d         = (pcb_mount_mode == "insert") ? 6.2 : 5.6;

sw1_xy             = [pcb_x0 + 51.054, pcb_y0 + 37.350];    // [53.05, 84.15] top-right front!
led1_xy            = [pcb_x0 + 32.258, pcb_y0 + 38.729];    // [34.26, 85.53] top edge!
led2_xy            = [pcb_x0 + 37.465, pcb_y0 + 38.729];    // [39.47, 85.53] top edge!

h5_xy              = [pcb_x0 + pcb_mount_holes[4][0], pcb_y0 + pcb_mount_holes[4][1]];
sw1_to_h5_ang      = atan2(h5_xy[1] - sw1_xy[1], h5_xy[0] - sw1_xy[0]);
btn_flat_r         = 2.35;
h5_flat_r          = 2.05;

servo_div_x        = 68.2;    // Separates servo body (X=70.5) from battery & electronics

// ---------------------------- HORIZONTAL ON-EDGE BATTERY BAY ----------------
// Tenergy 31004 oriented 72.0 (X) x 19.5 (Y) x 38.0 (Z) right inside main_body:
//   X: [-8.5, 65.0] = 73.5 mm inner length (clears servo_div_x 68.2 by 3.2 mm)
//   Y: [10.0, 30.6] = 20.6 mm slot height   (clears Case_BL/BR Y<=8.95 & Frame_Mid OD 32.0!)
//   Z: [ 1.6, 40.4] = 38.8 mm slot depth    (flush on 1.6 mm floor!)
bat_l_x            = 72.0;
bat_t_y            = 19.5;
bat_w_z            = 38.0;
bat_y0             = 10.0;
bat_y1             = 30.6;
bat_rail_t         = 1.5;     // Lower rail Y=8.5..10.0, upper rail Y=30.6..32.1 (fuses into Frame_Mid!)
bat_x_stop         = 65.0;    // Inner right end-stop wall (65.0..66.6)
door_thick         = 2.0;     // Outer door face X = -10.5..-8.5
door_tol           = 0.25;
door_y0            = 7.6;     // Covers battery (10.0..30.6) AND dual snap-arm rails cleanly!
door_y1            = 33.0;    // Clears barrel jack nut (Y >= 34.5) by 1.5 mm!

// Concealed ±Y snap-arms on battery_door (outside battery Y, zero outer slots!)
// Centered in Z = 18.0..23.0 -> 8.2 mm clear in front of Case_BL screw head (Z <= 9.8)!
bat_snap_z0        = 18.0;
bat_snap_z1        = 23.0;
bat_snap_arm_t     = 1.8;
bat_snap_barb_out  = 1.00;
bat_snap_barb_flat = 0.7;
bat_snap_ang_in    = 38;
bat_snap_ang_out   = 58;
bat_snap_root_x    = -8.5;
bat_snap_barb_x    = 17.2;    // Lands right inside solid detent block X = 12.0..23.0!
bat_snap_tip_x     = 20.5;
bat_detent_x0      = 12.0;    // 2.8 mm clear of Case_BL boss (X <= 9.8), 13.7 mm left of Frame_Mid!
bat_detent_x1      = 23.0;
bat_detent_depth   = 0.90;    // Leaves >= 1.2 mm solid backing wall in detent block

// Tool-free fingernail pull notch along battery_door rear (-Z) edge
pull_notch_y0      = 14.0;
pull_notch_y1      = 26.0;
pull_notch_h_z     = 3.2;
pull_notch_depth   = 1.0;

// ---------------------------- FRONT_COVER RABBET & 5 CONCEALED SNAP-ARMS ----
rabbet_d_z         = 1.8;     // Alignment lip (Z = 38.6..40.4)
rabbet_t           = 1.1;
rabbet_tol         = 0.25;

cov_snap_len       = 7.2;     // Projects Z = 33.2..40.4 (11.7 mm clear above 21.5 mm servo!)
cov_snap_t         = 1.6;
cov_snap_barb_out  = 0.90;
cov_snap_barb_z    = 36.0;
cov_snap_barb_flat = 0.6;
cov_snap_barb_run  = 1.15;    // ~38° print angle (zero overhang warning!)
cov_snap_pocket_d  = 0.85;    // Leaves >= 1.75 mm outer wall (1.15 mm on 2.0 mm right servo wall!)
cov_snap_defs = [
    [20.0, 10.0, "bot"],      // Bottom-left  (X=15..25)
    [48.0, 10.0, "bot"],      // Bottom-right (X=43..53; clears Case_BR boss)
    [74.0, 10.0, "left"],     // Left-upper   (Y=69..79; clears H3 rib, barrel jack & door!)
    [83.0,  9.0, "wing"],     // Top-wing     (X=78.5..87.5; clears OPB741WZ)
    [25.0, 10.0, "right"],    // Right-lower  (Y=20..30; Z=33.2..40.4 clears 21.5 mm servo!)
];
pry_notch_x0       = 31.0;
pry_notch_x1       = 37.0;
pry_notch_depth_y  = 1.0;
pry_notch_h_z      = 1.1;

// ---------------------------- BUTTON (SW1 PLUNGER) --------------------------
sw1_height         = 1.5;
btn_hole_d         = 4.8;
btn_stem_d         = 4.2;
btn_flange_d       = 6.0;
btn_flange_t       = 0.7;
btn_proud          = 1.5;
btn_gap_to_sw1     = 0.05;

// ---------------------------- ULTRA-SHORT LED LIGHT PIPES (~4.2 mm!) --------
led_hole_d         = 3.2;
led_pipe_tol       = 0.15;
led_base_t         = 1.0;
led_dome_proud     = 0.6;
led_pipe_base_y    = case_y1_main - wall - led_base_t;      // 88.90

// ---------------------------- SERVO ARM (CALIBRATION JIG) -------------------
servo_shaft_xy     = [82.4, 40.3];
arm_len            = 35.4;
arm_disc_d         = 39.6;
arm_hub_d          = 27.7;
arm_angle_max      =   9.9;
arm_angle_engaged  = -21.8;
arm_angle_park     = -103.8;

// ---------------------------- LOGO & DC BARREL JACK -------------------------
logo_svg           = "ir-logo-icon.svg";
logo_target_h      = 36.0;    // Clean 34.0 x 36.0 mm in lower-left canvas!
logo_depth         = 1.2;     // Leaves 2.0 mm solid backing in 3.2 mm faceplate!
logo_center_xy     = [18.0, 23.5];
logo_svg_raw_w     = 102.7617;
logo_svg_raw_h     = 108.8086;

// Left-wall ("back") DC barrel jack sitting cleanly ABOVE battery door & BELOW PCB!
barrel_jack_d      = 8.2;
barrel_jack_left   = [40.0, 18.0]; // [Y, Z] — 1.5 mm above door (33.0), 1.3 mm below PCB (46.8)!

// ============================================================================
// 2D SILHOUETTE & SHARED HELPERS
// ============================================================================
module case_outer_2d() {
    offset(r = tip_round_r) offset(delta = -tip_round_r)
    difference() {
        union() {
            offset(delta = -inner_fillet_r) offset(r = inner_fillet_r)
            offset(r = corner_r) offset(delta = -corner_r)
            polygon([
                [case_x0,               case_y0],
                [servo_wall_xo,         case_y0],
                [servo_wall_xo,         case_y1_wing],
                [wing_ramp_x1,          case_y1_wing],
                [wing_ramp_x0,          case_y1_main],
                [case_x0 + top_chamfer, case_y1_main],
                [case_x0,               case_y1_main - top_chamfer],
            ]);
            translate([servo_wall_xo - 10.0, fw_cy])
                square([fw_cx - (servo_wall_xo - 10.0), case_y1_wing - fw_cy]);
        }
        intersection() {
            translate([fw_cx, fw_cy])
                circle(r = servo_arc_r, $fn = 180);
            translate([0, fw_cy])
                square([fw_cx * 2, case_y1_wing + 20.0 - fw_cy]);
        }
    }
}

module plate_2d() {
    offset(r = plate_corner_r) offset(delta = -plate_corner_r)
    offset(delta = -3.0) offset(r = 3.0)
    polygon([
        [0, 0], [plate_len, 0], [plate_len, plate_h_wing],
        [plate_ramp_x1, plate_h_wing], [plate_ramp_x0, plate_h_rect], [0, plate_h_rect],
    ]);
}

module main_body_cavity_2d() {
    union() {
        offset(delta = -wall) case_outer_2d();
        // Thin straight servo wall locally to 2.0 mm (X_inner = 92.6, +1.1 clear of plate)
        intersection() {
            offset(delta = -servo_wall_t) case_outer_2d();
            translate([servo_wall_xo - servo_wall_t - 5.0, case_y0 + bot_wall_t])
                square([5.5, fw_cy - (case_y0 + bot_wall_t)]);
        }
        // Thin bottom wall to 2.0 mm (Y_inner = 2.0, flush outer bottom Y = 0.0!)
        intersection() {
            offset(delta = -bot_wall_t) case_outer_2d();
            translate([case_x0 + wall, case_y0 + bot_wall_t])
                square([(servo_wall_xo - bot_wall_t) - (case_x0 + wall), (wall - bot_wall_t) + 0.5]);
        }
    }
}

module cov_snap_barb_2d(is_pocket = false) {
    ext = is_pocket ? cov_snap_pocket_d : cov_snap_barb_out;
    run = cov_snap_barb_run;
    hf  = cov_snap_barb_flat / 2;
    zb  = cov_snap_barb_z;
    if (is_pocket) {
        polygon([
            [-0.2, zb - hf - run - 0.3],
            [ext,  zb - hf - 0.15],
            [ext,  zb + hf + 0.15],
            [-0.2, zb + hf + run + 0.3],
        ]);
    } else {
        polygon([
            [-0.1, zb - hf - run],
            [ext,  zb - hf],
            [ext,  zb + hf],
            [-0.1, zb + hf + run],
        ]);
    }
}

module cov_snap_feature(def, is_pocket = false) {
    pos  = def[0];
    w    = def[1];
    side = def[2];
    arm_z0 = z_front_inner - cov_snap_len;
    if (side == "bot") {
        y_wall_in = case_y0 + bot_wall_t;
        y_arm_out = y_wall_in - (is_pocket ? 0.0 : rabbet_tol);
        translate([pos + w / 2, y_arm_out, 0])
            rotate([90, 0, -90])
                linear_extrude(height = w) {
                    if (is_pocket) cov_snap_barb_2d(true);
                    else {
                        translate([-cov_snap_t, arm_z0])
                            square([cov_snap_t, cov_snap_len + 0.25]);
                        cov_snap_barb_2d(false);
                    }
                }
    } else if (side == "left") {
        x_wall_in = case_x0 + wall;
        x_arm_out = x_wall_in - (is_pocket ? 0.0 : rabbet_tol);
        // rotate([90, 0, 180]) maps +z_local (0..w) -> +y_global!
        translate([x_arm_out, pos - w / 2, 0])
            rotate([90, 0, 180])
                linear_extrude(height = w) {
                    if (is_pocket) cov_snap_barb_2d(true);
                    else {
                        translate([-cov_snap_t, arm_z0])
                            square([cov_snap_t, cov_snap_len + 0.25]);
                        cov_snap_barb_2d(false);
                    }
                }
    } else if (side == "wing") {
        y_wall_in = case_y1_wing - wall;
        y_arm_out = y_wall_in + (is_pocket ? 0.0 : -rabbet_tol);
        translate([pos - w / 2, y_arm_out, 0])
            rotate([90, 0, 90])
                linear_extrude(height = w) {
                    if (is_pocket) cov_snap_barb_2d(true);
                    else {
                        translate([-cov_snap_t, arm_z0])
                            square([cov_snap_t, cov_snap_len + 0.25]);
                        cov_snap_barb_2d(false);
                    }
                }
    } else if (side == "right") {
        x_wall_in = servo_wall_xo - servo_wall_t;    // 92.6
        x_arm_out = x_wall_in + (is_pocket ? 0.0 : -rabbet_tol);
        // rotate([90, 0, 0]) maps +x_local -> +x_global, +z_local -> -y_global, +y_local -> +z_global
        translate([x_arm_out, pos + w / 2, 0])
            rotate([90, 0, 0])
                linear_extrude(height = w) {
                    if (is_pocket) cov_snap_barb_2d(true);
                    else {
                        translate([-cov_snap_t, arm_z0])
                            square([cov_snap_t, cov_snap_len + 0.25]);
                        cov_snap_barb_2d(false);
                    }
                }
    }
}

// ============================================================================
// PART 1: MAIN BODY (single tub + on-edge battery chute + tunnels, back down!)
// ============================================================================
module main_body() {
    difference() {
        union() {
            // Solid-floor monolithic tub Z = 0.0..40.4 (1.6 mm floor seals PCB behind!)
            difference() {
                linear_extrude(height = z_front_inner)
                    case_outer_2d();
                translate([0, 0, body_floor_t])
                    linear_extrude(height = z_front_inner - body_floor_t + 0.2)
                        main_body_cavity_2d();
            }

            // Horizontal battery chute rails (vertical in +Z -> 0.0 mm² overhangs!):
            //   Lower rail starts at X=10.5 (completely clears Case_BL [5.2, 4.7]!)
            //   Upper rail starts at X=3.0 (leaves X=-8.5..3.0 open wire-tuck bay to J2!)
            //   Both overlap +0.2 into right end-stop wall and fuse into Frame_Mid!
            translate([10.5, bat_y0 - bat_rail_t, body_floor_t - 0.1])
                cube([bat_x_stop - 10.5 + 0.2, bat_rail_t, z_front_inner - body_floor_t + 0.1]);
            translate([3.0, bat_y1, body_floor_t - 0.1])
                cube([bat_x_stop - 3.0 + 0.2, bat_rail_t, z_front_inner - body_floor_t + 0.1]);
            // Right battery end-stop wall (X = 65.0..66.6; clears Case_BR [61.8, 4.7] & servo!)
            translate([bat_x_stop, bat_y0 - bat_rail_t, body_floor_t - 0.1])
                cube([1.6, (bat_y1 - bat_y0) + 2 * bat_rail_t, z_front_inner - body_floor_t + 0.1]);

            // Rigid vertical detent blocks (0.0 mm² overhangs!) for battery_door ±Y snap-arms
            // Lower block (X=12..23, Y=6.2..9.8 -> clears Case_BL boss X<=9.8!)
            translate([bat_detent_x0, door_y0 - 1.4, body_floor_t - 0.1])
                cube([bat_detent_x1 - bat_detent_x0, (bat_y0 - bat_rail_t) - (door_y0 - 1.4) + 0.2, z_front_inner - body_floor_t + 0.1]);
            // Upper block (X=12..23, Y=31.8..34.4 -> clears barrel jack X<-4 & Frame_Mid X>=37!)
            translate([bat_detent_x0, bat_y1 + bat_rail_t - 0.2, body_floor_t - 0.1])
                cube([bat_detent_x1 - bat_detent_x0, (door_y1 + 1.4) - (bat_y1 + bat_rail_t - 0.2), z_front_inner - body_floor_t + 0.1]);

            // 4 short internal plate-clamping bosses (Case_BL/TL/BR/TR, Z = 0.0..5.0)
            for (p = plate_holes)
                translate([p[0], p[1], 0])
                    cylinder(d = case_boss_d, h = case_boss_h);

            // 2 full-height structural bolt-access tunnels (Frame_Mid & Frame_Top)
            // Step down 1.4 mm at Z = 39.0 so front_cover's matching collars center cleanly!
            for (sp = [frame_mid_hole, frame_top_hole])
                translate([sp[0], sp[1], 0])
                    cylinder(d = tunnel_od, h = z_front_inner - tunnel_collar_h);

            // Solid servo divider wall (merges straight into Frame_Top tunnel!)
            translate([servo_div_x, case_y0 + bot_wall_t - 0.5, 0])
                cube([1.8, (frame_top_hole[1] - tunnel_od / 2 + 1.0) - (case_y0 + bot_wall_t - 0.5), z_pcb_comp]);
        }

        // Left-wall battery door opening (Y = 7.6..33.0, Z = 1.62..40.6 — non-coplanar w/ floor!)
        translate([case_x0 - 0.5, door_y0, body_floor_t + 0.02])
            cube([wall + 1.0, door_y1 - door_y0, z_front_inner - body_floor_t + 0.5]);

        // Vertical ±Y snap-detent pockets inside detent blocks (Z = 17.6..40.6 -> 0.0 mm² overhang!)
        translate([bat_snap_barb_x - 2.2, door_y0 - 0.2, bat_snap_z0 - 0.4])
            cube([4.4, bat_detent_depth + 0.2, z_front_inner - (bat_snap_z0 - 0.4) + 0.4]);
        translate([bat_snap_barb_x - 2.2, door_y1 - bat_detent_depth, bat_snap_z0 - 0.4])
            cube([4.4, bat_detent_depth + 0.2, z_front_inner - (bat_snap_z0 - 0.4) + 0.4]);

        // Servo U-notch cutout straight through floor (clears servo body Z=-18..21.5!)
        translate([70.2, 7.2, -0.1])
            cube([22.4, 40.3, body_floor_t + 0.3]);

        // Compact OPB741WZ reflective optical sensor opening (13.0 x 6.0 mm)
        translate([servo_wall_xo - 4.0, sensor_open_y0, -0.1])
            cube([16.0, sensor_open_w, sensor_open_z + 0.1]);

        // Left-wall ("back") DC barrel jack hole (ABOVE battery door, BELOW PCB!)
        translate([case_x0 - 1.0, barrel_jack_left[0], barrel_jack_left[1]])
            rotate([0, 90, 0])
                cylinder(d = barrel_jack_d, h = wall + 2.5);

        // Ultra-short top LED light-pipe through-holes (Z = 35.1 — below seam Z=40.4!)
        for (lp = [led1_xy, led2_xy])
            translate([lp[0], case_y1_main - wall - 0.5, z_led_center])
                rotate([-90, 0, 0])
                    cylinder(d = led_hole_d, h = wall + 1.5);

        // 4 short plate-screw bores + SHCS head/driver clearance (flush at Z = -3.0!)
        for (p = plate_holes) {
            translate([p[0], p[1], -0.2])
                cylinder(d = case_screw_d, h = case_boss_h + 0.4);
            translate([p[0], p[1], case_boss_h - 0.05])
                cylinder(d = case_screw_relief_d, h = z_front_inner + 1.0);
        }

        // 2 Frame_Mid & Frame_Top axial bolt tunnels (4.0 mm clamping floor at Z = 0..4.0!)
        for (sp = [frame_mid_hole, frame_top_hole]) {
            translate([sp[0], sp[1], -0.2])
                cylinder(d = spacer_bore_d, h = tunnel_floor_h + 0.4);
            translate([sp[0], sp[1], tunnel_floor_h])
                cylinder(d = tunnel_id, h = z_front_inner + 1.0);
        }

        // 5 internal support-free snap-detent pockets for front_cover (0 exterior holes!)
        for (d = cov_snap_defs)
            cov_snap_feature(d, true);
    }
}

// ============================================================================
// PART 2: FRONT COVER (print logo-face down on Z=43.6, ZERO supports!)
// ============================================================================
module front_cover() {
    difference() {
        union() {
            // Sleek 3.2 mm outer faceplate (Z = 40.4..43.6)
            translate([0, 0, z_front_inner])
                linear_extrude(height = front_wall_pcb)
                    case_outer_2d();

            // Inner alignment rabbet (1.8 mm tall) with ALL clearance cutouts applied
            // before unioning so H1..H5 standoffs & snap-arms stay 100% fused!
            difference() {
                translate([0, 0, z_front_inner - rabbet_d_z])
                    linear_extrude(height = rabbet_d_z + 0.1)
                        difference() {
                            offset(delta = -rabbet_tol) main_body_cavity_2d();
                            offset(delta = -(rabbet_tol + rabbet_t)) main_body_cavity_2d();
                        }

                // Clear rabbet around PCB footprint & H3 rib (stops strictly below Z=40.4!)
                translate([pcb_x0 - 0.5, pcb_y0 - 0.5, z_front_inner - rabbet_d_z - 0.2])
                    cube([pcb_w + 1.0, pcb_h + 2.0, rabbet_d_z + 0.18]);
                translate([case_x0 + wall - 0.5, pcb_y0 + pcb_mount_holes[2][1] - 2.0, z_front_inner - rabbet_d_z - 0.2])
                    cube([4.0, 4.0, rabbet_d_z + 0.18]);

                // Clear rabbet across left-wall battery doorway (Y = 7.0..33.6) so battery
                // slides straight out cleanly with zero lip snagging!
                translate([case_x0 + wall - 0.3, door_y0 - 0.6, z_front_inner - rabbet_d_z - 0.2])
                    cube([rabbet_t + rabbet_tol + 0.8, (door_y1 - door_y0) + 1.2, rabbet_d_z + 0.18]);

                // Clear rabbet immediately around the 5 flexing snap-arms
                for (d = cov_snap_defs) {
                    pos = d[0]; w = d[1]; side = d[2];
                    slot_w = w + 1.6;
                    if (side == "bot")
                        translate([pos - slot_w / 2, case_y0 + bot_wall_t - 0.2, z_front_inner - rabbet_d_z - 0.2])
                            cube([slot_w, rabbet_t + rabbet_tol + 0.5, rabbet_d_z + 0.18]);
                    else if (side == "left")
                        translate([case_x0 + wall - 0.2, pos - slot_w / 2, z_front_inner - rabbet_d_z - 0.2])
                            cube([rabbet_t + rabbet_tol + 0.5, slot_w, rabbet_d_z + 0.18]);
                    else if (side == "wing")
                        translate([pos - slot_w / 2, case_y1_wing - wall - rabbet_t - rabbet_tol - 0.3, z_front_inner - rabbet_d_z - 0.2])
                            cube([slot_w, rabbet_t + rabbet_tol + 0.5, rabbet_d_z + 0.18]);
                    else if (side == "right")
                        translate([servo_wall_xo - servo_wall_t - rabbet_t - rabbet_tol - 0.3, pos - slot_w / 2, z_front_inner - rabbet_d_z - 0.2])
                            cube([rabbet_t + rabbet_tol + 0.5, slot_w, rabbet_d_z + 0.18]);
                }
            }

            // Dual centering collars around Frame_Mid & Frame_Top bolt tunnels
            for (sp = [frame_mid_hole, frame_top_hole])
                translate([sp[0], sp[1], z_front_inner - tunnel_collar_h])
                    cylinder(d = tunnel_od, h = tunnel_collar_h + 0.1);

            // 5 raised PCB standoffs at H1..H5 (2.6 mm air gap behind PCB!)
            for (i = [0 : 4]) {
                h = pcb_mount_holes[i];
                translate([pcb_x0 + h[0], pcb_y0 + h[1], z_pcb_back])
                    if (i == 4) {
                        difference() {
                            cylinder(d = pcb_boss_d, h = pcb_standoff_h + 0.2);
                            rotate([0, 0, sw1_to_h5_ang + 180])
                                translate([h5_flat_r, -pcb_boss_d, -0.1])
                                    cube([pcb_boss_d, 2 * pcb_boss_d, pcb_standoff_h + 0.5]);
                        }
                    } else {
                        cylinder(d = pcb_boss_d, h = pcb_standoff_h + 0.2);
                    }
            }
            // Slim stabilizing rib tying H3 straight to left inner wall
            translate([case_x0 + wall * 0.5, pcb_y0 + pcb_mount_holes[2][1] - 1.3, z_pcb_back])
                cube([(pcb_x0 + pcb_mount_holes[2][0]) - (case_x0 + wall * 0.5), 2.6, pcb_standoff_h + 0.2]);

            // 5 concealed cantilever snap-arms
            for (d = cov_snap_defs)
                cov_snap_feature(d, false);
        }

        // Frame_Mid & Frame_Top through-bores + 0.6 mm outer chamfer for bolt_plug
        for (sp = [frame_mid_hole, frame_top_hole]) {
            translate([sp[0], sp[1], z_front_inner - tunnel_collar_h - 0.5])
                cylinder(d = tunnel_id, h = front_wall_pcb + tunnel_collar_h + 1.0);
            translate([sp[0], sp[1], case_z_end - 0.6])
                cylinder(d1 = tunnel_id, d2 = tunnel_id + 1.2, h = 0.7);
        }

        // SW1 button through-bore
        translate([sw1_xy[0], sw1_xy[1], z_front_inner - 0.1])
            cylinder(d = btn_hole_d, h = front_wall_pcb + 1.0);

        // 5 blind PCB mounting pilot holes (H1..H5)
        for (h = pcb_mount_holes) {
            hole_d = (pcb_mount_mode == "insert") ? pcb_insert_d : pcb_pilot_d;
            hole_depth = (pcb_screw_len - pcb_thick) + 0.2;
            translate([pcb_x0 + h[0], pcb_y0 + h[1], z_pcb_back - 0.1])
                cylinder(d = hole_d, h = hole_depth + 0.1);
        }

        // Bold 36 mm x 1.2 mm etched iR vector logo (2.0 mm solid backing behind!)
        if (show_logo) {
            s = logo_target_h / logo_svg_raw_h;
            translate([logo_center_xy[0], logo_center_xy[1], case_z_end - logo_depth])
                linear_extrude(height = logo_depth + 0.2)
                    scale([s, s])
                        translate([-logo_svg_raw_w / 2, -logo_svg_raw_h / 2])
                            import(logo_svg);
        }

        // Subtle bottom-seam factory-service pry slot
        translate([pry_notch_x0, case_y0 - 0.1, z_front_inner - 0.05])
            cube([pry_notch_x1 - pry_notch_x0, pry_notch_depth_y + 0.1, pry_notch_h_z + 0.05]);
    }
}

// ============================================================================
// PART 3: FEATHERWEIGHT SPACER BRIDGE (replaces entire rear_pod! ~6 g PETG!)
// ============================================================================
// Exact 26.5 mm twin spacer posts joined by a slim 5 x 4 mm rib tucked flush
// on the roller-frame side (Z = -29.5..-25.5; 7.5 mm clear of servo body and
// 24.6 mm clear of parked magnet arm!). Prints flat on Z=0 with 0 overhangs!
module spacer_bridge() {
    difference() {
        union() {
            for (sp = [frame_mid_hole, frame_top_hole])
                translate([sp[0], sp[1], spacer_z_back])
                    cylinder(d = spacer_od, h = spacer_len);
            translate([0, 0, spacer_z_back])
                linear_extrude(height = bridge_rib_t)
                    hull() {
                        translate(frame_mid_hole) circle(d = bridge_rib_w);
                        translate(frame_top_hole) circle(d = bridge_rib_w);
                    }
        }
        for (sp = [frame_mid_hole, frame_top_hole])
            translate([sp[0], sp[1], spacer_z_back - 0.5])
                cylinder(d = spacer_bore_d, h = spacer_len + 1.0);
    }
}

// ============================================================================
// PART 4: COMPACT LEFT-WALL BATTERY DOOR (tool-free, 0 outer slots!)
// ============================================================================
module bat_snap_arm_2d(y_outer, dir_y) {
    y_in   = y_outer - dir_y * bat_snap_arm_t;
    dx_in  = bat_snap_barb_out / tan(bat_snap_ang_in);
    dx_out = bat_snap_barb_out / tan(bat_snap_ang_out);
    hf     = bat_snap_barb_flat / 2;
    union() {
        polygon([
            [bat_snap_root_x, y_outer], [bat_snap_tip_x, y_outer],
            [bat_snap_tip_x,  y_in],    [bat_snap_root_x, y_in],
        ]);
        polygon([
            [bat_snap_barb_x - hf - dx_out, y_outer],
            [bat_snap_barb_x - hf,          y_outer + dir_y * bat_snap_barb_out],
            [bat_snap_barb_x + hf,          y_outer + dir_y * bat_snap_barb_out],
            [bat_snap_barb_x + hf + dx_in,  y_outer],
        ]);
        // Root fillet gusset on battery-facing side
        polygon([
            [bat_snap_root_x,       y_in],
            [bat_snap_root_x + 2.8, y_in],
            [bat_snap_root_x,       y_in - dir_y * 1.4],
        ]);
    }
}

module battery_door_mounted() {
    y0 = door_y0 + door_tol;                         // 7.85
    y1 = door_y1 - door_tol;                         // 32.75 (24.9 mm tall!)
    z0 = body_floor_t + door_tol;                    // 1.85
    z1 = z_front_inner - door_tol;                   // 40.15 (38.3 mm wide!)

    difference() {
        union() {
            // Solid flat sleek outer door plate (X = -10.5..-8.5)
            translate([case_x0, y0, z0])
                cube([door_thick, y1 - y0, z1 - z0]);

            // Subtle inner X stop-rib (keeps battery flush away from doorway seam)
            translate([case_x0 + door_thick - 0.1, bat_y0 + 1.0, z0 + 1.0])
                cube([0.6, (bat_y1 - bat_y0) - 2.0, (z1 - z0) - 2.0]);

            // Dual concealed ±Y flexing snap-arms (Z = 18.0..23.0 — clear of Case_BL & jack!)
            translate([0, 0, bat_snap_z0])
                linear_extrude(height = bat_snap_z1 - bat_snap_z0) {
                    bat_snap_arm_2d(y0, -1);
                    bat_snap_arm_2d(y1,  1);
                }
        }

        // Tool-free fingernail pull notch along rear (-Z) edge
        translate([0, pull_notch_y1, 0])
            rotate([90, 0, 0])
                linear_extrude(height = pull_notch_y1 - pull_notch_y0)
                    polygon([
                        [case_x0 - 0.1,              z0 - 0.1],
                        [case_x0 + pull_notch_depth, z0 - 0.1],
                        [case_x0 + pull_notch_depth, z0 + pull_notch_h_z - pull_notch_depth],
                        [case_x0 - 0.1,              z0 + pull_notch_h_z],
                    ]);
    }
}

module battery_door_part() {
    translate([0, 0, -case_x0])
        rotate([0, -90, 0])
            translate([0, -(door_y0 + door_y1) / 2, -(body_floor_t + z_front_inner) / 2])
                battery_door_mounted();
}

// ============================================================================
// PART 5: CAPTIVE SW1 BUTTON PLUNGER (print flange-down)
// ============================================================================
module button_part() {
    stem_h = (pcb_standoff_h + front_wall_pcb - sw1_height - btn_gap_to_sw1) + btn_proud;
    union() {
        difference() {
            cylinder(d = btn_flange_d, h = btn_flange_t);
            rotate([0, 0, sw1_to_h5_ang])
                translate([btn_flat_r, -btn_flange_d, -0.1])
                    cube([btn_flange_d, 2 * btn_flange_d, btn_flange_t + 0.2]);
        }
        cylinder(d = btn_stem_d, h = stem_h - 0.35);
        translate([0, 0, stem_h - 0.35])
            cylinder(d1 = btn_stem_d, d2 = btn_stem_d - 0.7, h = 0.35);
    }
}

// ============================================================================
// PART 6: ULTRA-SHORT DUAL CLEAR PETG LED LIGHT PIPE (~4.2 mm! Print flat!)
// ============================================================================
module light_pipe_geom() {
    pitch   = led2_xy[0] - led1_xy[0];
    pipe_d  = led_hole_d - 2 * led_pipe_tol;
    shaft_l = (case_y1_main - led_pipe_base_y - led_base_t) + led_dome_proud;

    union() {
        translate([-2.2, -pipe_d / 2, 0])
            cube([pitch + 4.4, pipe_d, led_base_t]);
        for (dx = [0, pitch]) {
            translate([dx, 0, led_base_t - 0.1]) {
                cylinder(d = pipe_d, h = shaft_l - pipe_d / 2 + 0.1);
                translate([0, 0, shaft_l - pipe_d / 2 + 0.1])
                    sphere(d = pipe_d, $fn = 32);
            }
        }
    }
}

module light_pipe_part() {
    pipe_d = led_hole_d - 2 * led_pipe_tol;
    translate([0, 0, pipe_d / 2])
        rotate([-90, 0, 0])
            light_pipe_geom();
}

// ============================================================================
// PART 7: FLUSH SNAP-IN BOLT PLUG CAP (print 2x, flat top-down!)
// ============================================================================
module bolt_plug_part() {
    cap_d   = tunnel_id + 1.0 - 2 * plug_tol;
    skirt_d = tunnel_id - 2 * plug_tol;
    difference() {
        union() {
            cylinder(d1 = cap_d, d2 = skirt_d, h = plug_cap_t);
            translate([0, 0, plug_cap_t - 0.1])
                cylinder(d = skirt_d, h = plug_skirt_h + 0.1);
            for (a = [0, 120, 240])
                rotate([0, 0, a])
                    translate([skirt_d / 2 - 0.15, 0, plug_cap_t + plug_skirt_h * 0.55])
                        scale([0.55, 1.0, 1.6])
                            sphere(d = 1.1, $fn = 24);
        }
        translate([0, 0, plug_cap_t])
            cylinder(d = skirt_d - 2 * plug_wall_t, h = plug_skirt_h + 0.5);
        for (a = [60, 180, 300])
            rotate([0, 0, a])
                translate([0, -0.55, plug_cap_t + 0.3])
                    cube([skirt_d, 1.1, plug_skirt_h + 0.5]);
        translate([cap_d / 2 - 0.55, -1.3, -0.1])
            cube([1.0, 2.6, 0.75]);
    }
}

// ============================================================================
// PART 8: 2 mm QUICK-PRINT FIT-CHECK TEMPLATE (print first!)
// ============================================================================
module template_part() {
    linear_extrude(height = 2.0) {
        difference() {
            case_outer_2d();
            for (p = plate_holes) translate(p) circle(d = case_screw_d);
            translate(frame_mid_hole) circle(d = tunnel_id);
            translate(frame_top_hole) circle(d = tunnel_id);
            translate([70.2, 7.2]) square([21.3, 40.2]);
            for (h = pcb_mount_holes)
                translate([pcb_x0 + h[0], pcb_y0 + h[1]]) circle(d = 2.4);
            translate(sw1_xy) circle(d = 4.0);
            translate([led1_xy[0], case_y1_main - 2.0]) circle(d = 2.0);
            translate([led2_xy[0], case_y1_main - 2.0]) circle(d = 2.0);
        }
    }
}

// ============================================================================
// MOCK HARDWARE (VISUALIZATION ONLY — never exported in STLs)
// ============================================================================
module mock_hardware() {
    if (show_plate)
        color([0.16, 0.17, 0.19, plate_alpha])
        translate([0, 0, -plate_thick])
        linear_extrude(height = plate_thick)
        difference() {
            plate_2d();
            translate([70.2, 7.2]) square([22.0, 40.2]);
            for (p = plate_holes) translate(p) circle(d = 4.0);
            translate(frame_mid_hole) circle(d = 5.5);
            translate(frame_top_hole) circle(d = 5.5);
        }

    // Green bolts show UNOBSTRUCTED straight-line front access for customer install!
    if (show_frame_bolts) {
        for (sp = [frame_mid_hole, frame_top_hole])
            color([0.2, 0.9, 0.35, 0.85]) {
                translate([sp[0], sp[1], spacer_z_back - 5])
                    cylinder(d = 5.0, h = spacer_len + plate_thick + tunnel_floor_h + 5);
                translate([sp[0], sp[1], tunnel_floor_h])
                    cylinder(d = 9.0, h = 4.0);
            }
    }

    if (show_servo)
        color([0.12, 0.12, 0.14, 0.9])
            translate([70.5, 7.5, -18.0]) cube([20.5, 40.0, 39.5]);

    if (show_magnet_arm) {
        for (cfg = [[arm_angle_max,     [0.95, 0.25, 0.15, 0.28]],
                    [arm_angle_engaged, [0.95, 0.48, 0.10, 0.45]],
                    [arm_angle_park,    [1.00, 0.80, 0.15, 0.60]]]) {
            color(cfg[1])
            translate([servo_shaft_xy[0], servo_shaft_xy[1], -plate_thick - 16.0])
            rotate([0, 0, cfg[0]])
            linear_extrude(height = 14.0)
            hull() {
                circle(d = arm_hub_d);
                translate([arm_len, 0]) circle(d = arm_disc_d);
            }
        }
        color([0.9, 0.9, 0.9, 0.95])
            translate([servo_shaft_xy[0], servo_shaft_xy[1], -plate_thick - 17.0])
                cylinder(d = 6.0, h = 17.0);
    }

    if (show_sensor)
        color([0.08, 0.08, 0.1, 0.95])
            translate([80.0, 62.5, 0.5]) cube([14.0, 15.0, 5.5]);

    // Horizontal on-edge Tenergy 31004 battery INSIDE main_body!
    if (show_battery)
        color([0.85, 0.90, 0.96, 0.92])
            translate([-7.5, bat_y0 + 0.55, body_floor_t + 0.4])
                cube([bat_l_x, bat_t_y, bat_w_z]);

    if (show_pcb) {
        color([0.08, 0.50, 0.22, pcb_alpha])
            translate([pcb_x0, pcb_y0, z_pcb_comp]) cube([pcb_w, pcb_h, pcb_thick]);
        color([0.2, 1.0, 0.2, 0.95])
            translate([led1_xy[0], led1_xy[1], z_pcb_comp - 0.8]) cube([1.6, 0.8, 0.8], center = true);
        color([0.9, 0.9, 0.2, 0.95])
            translate([led2_xy[0], led2_xy[1], z_pcb_comp - 0.8]) cube([1.6, 0.8, 0.8], center = true);
    }

    if (show_flywheel)
        color([0.1, 0.1, 0.12, 0.28])
            translate([fw_cx, fw_cy, -flywheel_width * 0.55])
                cylinder(d = flywheel_dia, h = flywheel_width, $fn = 120);
}

// ============================================================================
// TOP-LEVEL DISPATCH
// ============================================================================
if (part == "front_cover") {
    color([0.16, 0.17, 0.20])
        if (print_oriented) {
            translate([0, case_y0 + case_y1_main, case_z_end])
                rotate([180, 0, 0])
                    front_cover();
        } else {
            front_cover();
        }
} else if (part == "main_body") {
    color([0.20, 0.22, 0.26])
        main_body();
} else if (part == "spacer_bridge" || part == "rear_pod") {
    color([0.22, 0.25, 0.30])
        if (print_oriented) {
            translate([0, 0, -spacer_z_back])
                spacer_bridge();
        } else {
            spacer_bridge();
        }
} else if (part == "battery_door" || part == "battery_tray") {
    color([0.35, 0.38, 0.43])
        battery_door_part();
} else if (part == "button") {
    color([0.28, 0.28, 0.32])
        button_part();
} else if (part == "light_pipe") {
    color([0.85, 0.95, 1.0, 0.65])
        light_pipe_part();
} else if (part == "bolt_plug") {
    color([0.25, 0.27, 0.30])
        bolt_plug_part();
} else if (part == "template") {
    color([0.9, 0.45, 0.1])
        template_part();
} else if (part == "exploded") {
    mock_hardware();
    if (show_spacers) color([0.22, 0.25, 0.30]) translate([0, 0, -24]) spacer_bridge();
    if (show_body) color([0.20, 0.22, 0.26]) translate([0, 0, 14]) main_body();
    if (show_battery_door) color([0.35, 0.38, 0.43]) translate([-26, 0, 14]) battery_door_mounted();
    if (show_cover) color([0.16, 0.17, 0.20]) translate([0, 0, 48]) front_cover();
    if (show_button)
        color([0.32, 0.32, 0.36])
            translate([sw1_xy[0], sw1_xy[1], z_pcb_back + sw1_height + btn_gap_to_sw1 + 60])
                button_part();
    if (show_light_pipe)
        color([0.75, 0.95, 1.0, 0.7])
            translate([led1_xy[0], case_y1_main + 10, z_led_center + 14])
                rotate([-90, 0, 0])
                    light_pipe_geom();
    if (show_bolt_plugs)
        for (sp = [frame_mid_hole, frame_top_hole])
            color([0.28, 0.30, 0.34])
                translate([sp[0], sp[1], case_z_end + 64])
                    rotate([180, 0, 0])
                        bolt_plug_part();
} else {
    mock_hardware();
    if (show_spacers) color([0.22, 0.25, 0.30]) spacer_bridge();
    if (show_body) color([0.20, 0.22, 0.26]) main_body();
    if (show_battery_door) color([0.35, 0.38, 0.43]) battery_door_mounted();
    if (show_cover) color([0.16, 0.17, 0.20]) front_cover();
    if (show_button)
        color([0.32, 0.32, 0.36])
            translate([sw1_xy[0], sw1_xy[1], z_pcb_back + sw1_height + btn_gap_to_sw1])
                button_part();
    if (show_light_pipe)
        color([0.55, 1.0, 0.65, 0.85])
            translate([led1_xy[0], led_pipe_base_y, z_led_center])
                rotate([-90, 0, 0])
                    light_pipe_geom();
    if (show_bolt_plugs)
        for (sp = [frame_mid_hole, frame_top_hole])
            color([0.24, 0.26, 0.30])
                translate([sp[0], sp[1], case_z_end])
                    rotate([180, 0, 0])
                        bolt_plug_part();
}
