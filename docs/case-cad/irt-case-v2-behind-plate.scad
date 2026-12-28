// ============================================================================
// Inside Ride e-Motion IRT — OPTION 1 (v2 FINAL): Unified 2-Part Behind-Plate Box
// ============================================================================
// Production-polished, 3D-printable parametric enclosure for:
//   - Rev B PCB (MF-BIKE-v2-A_05-16A-14, 59.944 x 41.910 mm)
//   - Tenergy 31004 2S1P 18650 Li-ion battery (vertical behind plate)
//   - Power HD 1201MG servo + eccentric magnet arm (calibrated via jig photo!)
//   - TT Electronics / OPTEK OPB741WZ reflective optical speed sensor
//   - Current 91.5 x 66/80 mm anodized metal backing plate + 26.5 mm rear pod
//
// 2-Step Clean Install Architecture:
//   STEP 1 — Seat the metal backing plate flush inside rear_pod's 3.0 mm rim
//     pocket and bolt BOTH together onto the roller-frame triangle using the
//     2 frame bolts through the integrated 26.5 mm spacers (Frame_Mid &
//     Frame_Top — wide-open access before front_shell goes on!).
//   STEP 2 — Load front_shell (button, light pipe / 3 mm acrylic rod, PCB +
//     5x 7 mm screws, left-wall DC barrel jack, wired connectors in 23 mm
//     wired connectors in 23 mm headroom), feed the battery extension lead
//     around the left plate edge (hidden behind the full-height battery_door!),
//     seat front_shell's 2 top inner alignment lip-tabs into rear_pod's mating
//     bay/rim slot, and bolt straight through the 4 82° tapered corner posts
//     into the plate's 56.5 x 56.5 mm holes.
//   BATTERY — Plug battery into the extension lead, tuck wires in first, slide
//     into rear_pod's floor-backed left bay, and push battery_door flush shut
//     (dual wide ±Y click-tabs lock with 90° shoulders inside full-wall
//     rear_pod windows; dual floor guide-rails + mild 45° detents align the
//     rear edge straight in with snug top/bottom tension; twin hold-down tabs
//     seat the battery on the floor!).
//
// Dimensions vs old big-case (~148.5 x 109.6 mm):
//   - Outer footprint: ~103 mm waist x 77 mm main height (83.2 mm wing)
//   - Front thickness: 31.0 mm (23.0 mm headroom + 2.6 mm rear-PCB air gap + 3.8 mm wall!)
//   - Rear battery pod: 26.5 mm spacer + 3.0 mm plate pocket (29.5 mm total!)
//
// See docs/case-cad/specs.md for full measurements, BOM, & printing guide.
// ============================================================================

// ---------------------------- BUILD SELECTION -------------------------------
//   "assembly"     - Complete assembled preview
//   "exploded"     - 2-step exploded view (rear_pod, plate, arm, front_shell...)
//   "front_shell"  - Front box (auto-oriented logo-face down when print_oriented=true)
//   "rear_pod"     - Rear box + spacers (auto-oriented back-face down)
//   "battery_door" - Floor-clamping snap-in door (dual ±Y through-hole click-tabs
//                    + floor guide-rails/detents + twin hold-down tabs; alias: "battery_tray")
//   "button"       - Captive SW1 plunger button (flange-down)
//   "light_pipe"   - Dual clear PETG LED light pipe (flat, 100% infill)
//   "template"     - 2 mm quick-print fit-check template (print first!)
part = "assembly";

// ---------------------------- OPTIONS ---------------------------------------
show_logo         = true;
print_oriented    = true;    // Orient individual STL parts flat for support-free print
$fn               = 64;

// Visibility toggles (Window -> Customizer, preview only — never affects STLs)
show_shell        = true;
show_rear_pod     = true;
show_battery_door = true;
show_button       = true;
show_light_pipe   = true;
show_plate        = true;
show_pcb          = false;
show_battery      = true;
show_servo        = true;
show_sensor       = true;
show_magnet_arm   = true;
show_flywheel     = true;
show_frame_bolts  = true;
plate_alpha       = 0.35;
pcb_alpha         = 0.40;

// ---------------------------- PLATE, SPACERS & DRUM -------------------------
plate_len         = 91.5;
plate_h_rect      = 66.0;
plate_h_wing      = 80.0;
plate_thick       = 3.0;
spacer_len        = 26.5;    // Reduced 1.0 mm from 27.5 (rear_pod fit-test: 1.0 mm too thick)
spacer_od         = 13.0;
spacer_bore_d     = 5.2;     // Clearance for frame mounting bolt (~#10 / M5)

// Measured perpendicularly from servo-parked-calibration-jig.jpg (aspect 0.03% exact)
// and cross-checked on plate-both-sides.jpg:
frame_mid_hole    = [43.6, 38.6];
frame_top_hole    = [71.6, 59.7]; // Was 61.3 — physically 1.6 mm lower than Case_TR!
plate_ramp_x0     = 54.5;         // Was 56.5 — true CNC ramp starts at [54.5, 66.0]
plate_ramp_x1     = 72.6;         // Was 70.5 — true CNC ramp ends at [72.6, 80.0] (37.7°)
plate_corner_r    = 3.0;          // Rounded CNC plate corners
plate_holes = [
    [ 5.2,  4.7],            // Case_BL  (true 56.5 x 56.5 mm square!)
    [ 5.7, 61.4],            // Case_TL
    [61.8,  4.7],            // Case_BR
    [61.8, 61.4],            // Case_TR
];

// Flywheel / eddy-current drum arc — drum center calibrated to reference-plate.jpg
// (127 mm drum + 3 mm ref gap -> fw_cx = 160.1, fw_cy = 55.0).
// From fw_cy (55.0 mm) upward, a concentric concave arc of radius servo_arc_r
// (65.5 mm, uniform 2.0 mm radial gap to drum) shelters OPB741WZ and joins the
// straight vertical servo wall (servo_wall_xo = 94.6) with exact C1 tangency.
flywheel_dia       = 127.0;  // Fitted to reference-plate.jpg (R_drum = 63.5 mm)
flywheel_clearance = 3.0;
flywheel_width     = 52.0;
concave_r          = flywheel_dia / 2 + flywheel_clearance; // 66.5 mm (reference-plate calibration)
outer_waist_x      = 93.6;   // Matches reference-plate.jpg (closest X to drum at Y=55)
fw_cy              = 55.0;
fw_cx              = outer_waist_x + concave_r;             // 160.1 mm
servo_wall_xo      = 94.6;   // Straight vertical outer wall (2.0 mm clear of drum at Y=55)
servo_wall_t       = 2.0;    // Inner wall X = 92.6 (+1.1 clear of plate 91.5, +1.6 clear of servo 91.0)
servo_arc_r        = fw_cx - servo_wall_xo;                 // 65.5 mm (concentric, tangent at fw_cy)

// ---------------------------- MATCHED 2D ENVELOPE ---------------------------
wall               = 2.6;
bot_wall_t         = 2.0;    // Bottom front_shell wall thinned to match pod_wall (Y_inner=-0.4, snug 0.4 mm slip gap)
pcb_comp_clear     = 23.0;   // 23 mm connector/wire headroom above plate
pcb_thick          = 1.6;
pcb_standoff_h     = 2.6;    // Raised H1..H5 bosses -> true air gap behind PCB (matches inside-board-profile-cutout.jpg!)
front_wall_pcb     = 3.8;    // Thin solid front face (2.2 mm backing behind 1.6 mm logo; 6.4 mm total at bosses!)
corner_r           = 7.0;    // Smooth outer corners
inner_fillet_r     = 6.0;    // Smooth concave wing step bend
tip_round_r        = 4.0;    // Rounded flywheel tips matching plate-both-sides.jpg
top_chamfer        = 6.5;

case_x0            = -8.5;   // Left ("power nipple") wall
case_y0            = -2.4;   // Bottom edge (snug to plate Y=0: 2.0 mm wall + 0.4 mm slip gap!)
case_y1_main       = 74.6;   // 77.0 mm main height (+2.1 mm with case_y0 -> keeps 73.0 mm inner for 72 mm pack)
case_y1_wing       = 83.2;   // Covers 80 mm wing + 0.6 mm inner clearance (80.6 inner)
wing_ramp_x0       = 60.4;   // Parallel to plate's true 37.7° [54.5, 66] -> [72.6, 80] ramp!
wing_ramp_x1       = 71.5;

// OPB741WZ reflective optical sensor opening (13.0 mm wide in Y x 6.0 mm deep in Z)
sensor_open_y0     = 64.0;
sensor_open_w      = 13.0;   // Y = 64.0..77.0
sensor_open_z      = 6.0;    // Z = 0..6.0 (sits right over plate face)

z_pcb_comp         = pcb_comp_clear;                        // 23.0
z_pcb_back         = z_pcb_comp + pcb_thick;                // 24.6
z_front_inner      = z_pcb_back + pcb_standoff_h;           // 27.2 (recessed floor behind PCB!)
case_z_end         = z_front_inner + front_wall_pcb;        // 31.0
z_led_center       = z_pcb_comp - 1.1;                      // 21.9 (aligned to clear LED dome center)

pod_z_front        = 0.0;                                   // Flush with plate top
pod_z_plate        = -plate_thick;                          // -3.0
pod_z_back         = -plate_thick - spacer_len;             // -29.5 (was -30.5; -1.0 mm fix!)
pod_wall           = 2.0;

// ---------------------------- INTERLOCKING ALIGNMENT LIPS -------------------
// 2 top inner alignment lip-tabs project -Z off front_shell's inner top wall:
// Tab 1 nests inside rear_pod's battery bay, and Tab 2 seats into an explicit
// upward-facing receiver slot cut in rear_pod's Y=66.4..74.6 rim right of
// bat_div_x (zero collisions, 0.0 mm² overhangs!). Bottom tabs were removed
// because the bottom wall now sits snug against the plate (Y=0.0, Z=-3.0..0.0);
// 2 small half-lap bottom nubs/notches below align the bottom seam instead.
tab_d_z            = 2.6;
tab_t              = 1.2;
tab_tol            = 0.25;
lip_defs = [
    [14.0, case_y1_main - pod_wall - tab_tol - tab_t / 2, 12.0], // Top left  (X=8..20, in bay)
    [40.0, case_y1_main - pod_wall - tab_tol - tab_t / 2, 10.0], // Top right (X=35..45, explicit slot!)
];

// Bottom mating male/female alignment nubs (open-inner half-lap notches!).
// Two small tapered nubs project -Z off front_shell's Z=0 bottom wall (flush
// with inner wall Y=-0.4, 0.4 mm clear of plate) into matching upward-facing
// notches cut inside rear_pod's 2.0 mm bottom wall (leaving 1.05 mm seamless
// outer wall, zero plate collision, 0.0 mm² overhangs on both parts!).
bot_nub_xs         = [4.5, 24.5]; // Clears battery_door (X<=-0.4), plate corners, & bay right (35.5); Z=-2.1..0.0 stays above snap window (Z<=-3.05)
bot_nub_w          = 5.0;
bot_nub_t_y        = 0.80;   // Exact 2x 0.4 mm perimeters (Y=-1.20..-0.40)
bot_nub_d_z        = 1.8;    // Projects Z=-1.8..0.0 (tapered tip over final 0.6 mm)
bot_nub_tol_x      = 0.25;
bot_nub_pocket_y   = 0.95;   // Cut Y=-1.35..-0.40 -> leaves 1.05 mm solid outer wall (matches snap_pocket_depth!)
bot_nub_pocket_z   = 2.1;    // 0.3 mm bottom clearance so rim seats flush at Z=0.0

// ---------------------------- REV B 1215 PCB (VERIFIED ON PHYSICAL BOARD) ---
// NOTE: The May 2014 MF-BIKE-v2-A_05-16A-14 Gerbers match H1, H4, LED1, LED2,
// J1/J2/J4/J5, and board size (59.944 x 41.910 mm), whereas the physical Rev B
// 1215 PCB (verified identically on board-1.jpg & board-3.jpg) shifts H2/H3/H5
// ~2.0 mm left in front view (-X_front), and SW1's round plunger sits 2.3 mm
// below its IPC-D-356A top solder pins.
pcb_w              = 59.944;
pcb_h              = 41.910;
pcb_x0             = 6.0;
pcb_y0             = 12.4;                                  // Top = 54.31
pcb_tol            = 0.35;
pcb_mount_holes = [
    [57.404,  2.540], // H1 (matches 2014 Gerber)
    [19.160,  2.720], // H2 (phys Rev B 1215; was 21.057)
    [ 4.350, 19.230], // H3 (phys Rev B 1215; was  6.452)
    [ 2.540, 39.370], // H4 (matches 2014 Gerber)
    [55.400, 38.900], // H5 (phys Rev B 1215; was 57.404, 39.370)
];
pcb_mount_mode     = "pilot"; // "pilot" (self-tap/hand-tap) or "insert" (heat-set brass)
pcb_screw_len      = 7.0;     // #2-56 x 3/16" SHCS (6.94 mm total)
pcb_pilot_d        = 2.10;    // Modeled Ø (FDM shrinks ~0.19 mm -> ~1.91 mm actual for #2-56 OD 2.18 mm)
pcb_insert_d       = 3.2;     // Short M2 / #2-56 heat-set brass insert OD
pcb_boss_d         = (pcb_mount_mode == "insert") ? 6.2 : 5.6;

sw1_xy             = [pcb_x0 + 51.054, pcb_y0 + 37.350];    // [57.05, 49.75] (plunger center!)
led1_xy            = [pcb_x0 + 32.258, pcb_y0 + 38.729];    // [38.26, 51.13]
led2_xy            = [pcb_x0 + 37.465, pcb_y0 + 38.729];    // [43.47, 51.13]

// Unit vector from SW1 -> H5 (dist = 4.614 mm -> D-flat button flange + trimmed H5 boss)
h5_xy              = [pcb_x0 + pcb_mount_holes[4][0], pcb_y0 + pcb_mount_holes[4][1]];
sw1_to_h5_ang      = atan2(h5_xy[1] - sw1_xy[1], h5_xy[0] - sw1_xy[0]);
btn_flat_r         = 2.35;    // D-flat on button flange toward H5 (clears stem R=2.10)
h5_flat_r          = 2.05;    // Trim H5 boss toward SW1 (1.00 mm wall to Ø2.10 pilot, 0.21 mm to flange!)

servo_div_x        = 68.2;    // Dedicated right-side servo/OPB741WZ compartment divider

// ---------------------------- BUTTON (SW1 PLUNGER) --------------------------
// Flange sits cleanly inside the 2.6 mm rear-PCB air gap (1.5 + 0.05 + 0.7 = 2.25 mm)!
sw1_height         = 1.5;     // EVQ-PLHA15 height off PCB back face
btn_hole_d         = 4.8;
btn_stem_d         = 4.2;
btn_flange_d       = 6.0;     // Captive over >270°, D-flat at 2.35 mm facing H5 boss!
btn_flange_t       = 0.7;
btn_proud          = 1.5;
btn_gap_to_sw1     = 0.05;

// ---------------------------- LED LIGHT PIPES -------------------------------
// Hole Ø 3.2 mm accepts EITHER the horizontally printed clear PETG insert below
// OR (recommended for maximum brightness!) two cut Ø 3.0 mm clear cast acrylic
// (PMMA) rods / Bivar 3 mm rigid light pipes with zero internal layer lines.
led_hole_d         = 3.2;
led_pipe_tol       = 0.15;
led_base_t         = 1.2;
led_dome_proud     = 0.8;
led_tower_bot_y    = pcb_y0 + pcb_h + 0.4;                  // 54.71

// ---------------------------- BATTERY BAY, DOOR & CLICK-LATCHES -------------
// Floor-backed rear_pod holds the Tenergy 31004 flat on a solid 1.6 mm floor:
//   1.6 mm rear_pod floor (-29.5..-27.9)
// + 19.5 mm Tenergy 31004 battery (-27.9..-8.4; 20.0 mm max -> -7.9)
// + 5.4 mm headroom to plate (-8.4..-3.0):
//     clears #10x1-1/2" (38.1 mm, tip -7.69) by 0.7 mm, measured 37.5 mm by 1.3 mm,
//     and M5x35 mm (tip -4.45) by 3.9 mm!
// Door clicks into full-wall through-hole windows in rear_pod's top/bottom
// walls via dual wide ±Y cantilever tabs with 90° locking shoulders (Z=-7.55..
// -3.35 clears battery & plate; zero cam-out under fore-aft roller surges!).
// Twin hold-down finger tabs (Y=14..22 & Y=42..50, strictly BETWEEN Case_BL &
// Case_TL bolts!) hold both 18650 cell crowns down against the floor.
bat_w_x            = 38.0;    // Vertical Tenergy 31004 X width
bat_l_y            = 72.0;    // Vertical Tenergy 31004 Y height
bat_t_z            = 19.5;    // Z thickness
bat_div_x          = 33.5;    // Right wall of battery bay (clears Frame_Mid!)
bat_floor_t        = 1.6;     // Solid rear_pod bay floor (set 1.2 for +0.4 mm bolt margin)
door_tol           = 0.25;
door_thick         = 2.0;     // Outer plate thickness matching pod_wall
door_push_t        = 1.3;     // Inner battery X-retaining push-pad thickness

// Hold-down finger tabs on battery_door (avoid Case_BL Y=2.2..7.2 & Case_TL Y=58.9..63.9!)
hold_tab_y_ranges  = [[14.0, 22.0], [42.0, 50.0]];
hold_tab_x1        = 26.5;    // Spans past both 18650 crowns (~4.7 & ~23.7); clears bat_div_x
hold_tab_h         = 1.8;
hold_tab_gap_z     = 0.2;     // Bottom = -8.2 (19.7 mm above floor; gentle clamp if pack is 20 mm)
hold_tab_ramp_len  = 4.0;     // Lead-in ramp at tip for effortless slide-in
hold_tab_ramp_dz   = 1.4;

// Wide 6.0 mm positive-locking press-pad (2.05 mm proud = 1.80 mm engagement,
// 0.20 mm recessed flush) + 45° entry lead-in ramp + 1.8 -> 1.2 mm tapered beam.
// Tapered 1.8 -> 1.2 mm arms keep PETG bending stress ~13-15 MPa across the
// Z-layers while clearing bat_div_x (33.5 mm).
snap_arm_t_root    = 1.8;     // Y thickness at curved door root (transitions cleanly to tip)
snap_arm_t_tip     = 1.2;     // Y thickness at locking button & ramp (3x 0.4 mm perimeters)
snap_arm_z0        = -7.55;   // Clears 19.5 mm battery by 0.8 mm (20.0 mm by 0.3 mm)
snap_arm_z1        = -3.35;   // 4.2 mm tall; clears plate (-3.0) by 0.35 mm & bridge droop
snap_barb_out      = 2.05;    // 1.80 mm engagement inside 2.0 mm wall (0.20 mm recessed flush)
snap_btn_w         = 6.0;     // Wide flat press-pad in X (+2.05 mm 45° ramp = 8.05 mm exposed target!)
snap_barb_ang_in   = 45;      // Crisp 45° entry lead-in (2.05 mm run; clears inside of window cleanly!)
snap_win_z0        = -7.80;   // Window floor (0.25 mm clear below arm)
snap_win_z1        = -3.05;   // Window ceiling (0.30 mm above arm; below plate & 0.95 mm under bot_nub)
snap_win_tol_back  = 0.25;    // Tight -X shoulder clearance (prevents rattle)
snap_win_tol_front = 0.0;     // Window reaches x_btn1 + ramp_run (0.25 mm past wall-entry crossing!)
snap_bot_root_x    = -8.0;    // Clipped flush to rounded bottom-left door corner
snap_bot_anchor_x  = -2.6;    // Effective beam taper start (inside curved inner wall X=-3.06)
snap_bot_btn_x0    = 20.5;    // 90° locking shoulder X (pad 20.5..26.5, ramp ..28.55, tip ~28.95 < 33.5)
snap_top_root_x    = -6.8;    // Clipped flush to chamfered top-left door corner
snap_top_anchor_x  = -0.2;    // Effective beam taper start (inside chamfered inner wall X=-0.66)
snap_top_btn_x0    = 22.5;    // 90° locking shoulder X (pad 22.5..28.5, ramp ..30.55, tip ~30.95 < 33.5)

// Floor-plane guide-rails + mild detent bumps (Z=-29.50..-28.05, inside rear_pod's
// 1.6 mm floor — zero battery/bolt-headroom loss!). Guides the door straight in
// and adds ~1.6 N snug rear-edge retention via 45° release / 35° entry ramps
// (45° overhang prints support-free; pinch ONLY the two front 90° tabs to pull out!).
floor_rail_t         = 1.6;   // Y thickness (4x 0.4 mm perimeters; ~13 MPa in PETG)
floor_rail_z0        = pod_z_back;                          // -29.50 (flush on back face)
floor_rail_z1        = pod_z_back + bat_floor_t - 0.15;     // -28.05 (1.45 mm tall; 0.20 mm clear of battery)
floor_rail_barb_out  = 1.05;  // 0.80 mm engagement inside 0.95 mm blind pocket (1.05 mm solid outer wall)
floor_rail_barb_flat = 0.8;   // Flat peak land
floor_rail_ang_in    = 35;    // Entry ramp (~1.50 mm run)
floor_rail_ang_out   = 45;    // Release ramp (~1.05 mm run; 45° overhang = support-free!)
floor_rail_pocket_d  = 0.95;  // Blind detent pocket depth in rear_pod 2.0 mm wall
floor_rail_slot_w    = 3.0;   // Floor groove width from bay inner wall (allows 0.80 mm flex + 0.35 mm margin)
floor_rail_bot_barb_x = 15.0; // Bottom detent X (barb 13.55..16.90, slot to 18.0)
floor_rail_top_barb_x = 17.0; // Top detent X (barb 15.55..18.90, slot to 20.0)

// Tool-free fingernail pull notch on door's rear (-Z) edge
pull_notch_y0      = 27.0;
pull_notch_y1      = 41.0;
pull_notch_h_z     = 3.2;
pull_notch_depth   = 1.0;     // Leaves 1.0 mm solid door wall behind recess

// Internal wire pass-through space (upper corner clear of push-pad & hold-down tabs)
wire_ch_y0         = 53.0;
wire_ch_y1         = 63.0;

// ---------------------------- SERVO ARM (CALIBRATION JIG) -------------------
servo_shaft_xy     = [82.4, 40.3];
arm_len            = 35.4;
arm_disc_d         = 39.6;
arm_hub_d          = 27.7;
arm_angle_max      =   9.9;   // Jig "700"
arm_angle_engaged  = -21.8;   // Jig "1150"
arm_angle_park     = -103.8;  // Jig parked "2000"

// Power HD 1501MG / 1201MG mounting-tab clearance notch on Frame_Top boss.
// Datasheet: 40.7 x 20.5 x 39.5 mm body, 54.5 mm tab span (6.9 mm past each end),
// 2.5 mm thick tab at 26.6 mm from bottom cap (flush against plate back Z=-5.5..-3.0).
// Centered in U-notch (Y=27.3), upper tab reaches Y≈54.55 -> overlaps Frame_Top boss
// (Y=53.2..66.2) by ~1.35 mm. Stepped notch (Z=-7.0..-3.0) opens +Z in print orientation
// (0.0 mm² overhang), keeps bottom 22.5 mm (85%) of spacer full 360° round, and leaves
// 1.90 mm radial wall to the Ø5.2 mm bore at the notched top.
servo_tab_notch_x0 = 70.0;    // 0.5 mm clear left of tab (X=70.5..91.0)
servo_tab_notch_x1 = 92.0;    // Clears boss OD (78.1) & outer wall cleanly (no slivers)
servo_tab_notch_y0 = 47.0;    // Starts just inside U-notch edge (47.4)
servo_tab_notch_y1 = 55.2;    // +0.65 mm past 54.55 mm tab; 1.90 mm wall to Ø5.2 bore
servo_tab_notch_z0 = -7.0;    // 4.0 mm below plate (-3.0): +1.5 mm clear under 2.5 mm tab

// ---------------------------- LOGO, JACK, FASTENERS -------------------------
logo_svg           = "ir-logo-icon.svg";
logo_target_h      = 44.0;
logo_depth         = 1.6;
logo_center_xy     = [36.0, 34.0];
logo_svg_raw_w     = 102.7617;
logo_svg_raw_h     = 108.8086;

barrel_jack_d      = 8.2;
barrel_jack_left   = [35.5, 13.0]; // Centered in 23 mm front cavity

plate_screw_d      = 5.3;    // Modeled Ø (prints ~5.1 mm -> clears #10 4.83 mm & M5 5.0 mm x ~38 mm bolts!)
plate_head_d       = 10.2;   // Tapered FHCS head clearance (#10 9.78 mm / M5 ~10.0 mm)
plate_csink_ang    = 82;     // Set 90 if metric M5
plate_boss_d       = 9.6;    // Stout 2.15 mm wall around 5.3 mm bore

// ============================================================================
// 2D SILHOUETTE & HELPERS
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
            // Upper wing extension right of servo_wall_xo (strictly above fw_cy)
            // so corner offsets above never create a protruding step on the concave arc.
            translate([servo_wall_xo - 10.0, fw_cy])
                square([fw_cx - (servo_wall_xo - 10.0), case_y1_wing - fw_cy]);
        }
        // Concentric concave arc strictly above fw_cy — joins straight servo_wall_xo
        // tangentially at (servo_wall_xo, fw_cy) with uniform 2.0 mm drum clearance.
        intersection() {
            translate([fw_cx, fw_cy])
                circle(r = servo_arc_r, $fn = 180);
            translate([0, fw_cy])
                square([fw_cx * 2, case_y1_wing + 20.0 - fw_cy]);
        }
    }
}

module plate_2d() {
    // True CNC plate contour (jig_plate_fit2.png, 0.03% aspect accuracy):
    // ramp [54.5, 66.0] -> [72.6, 80.0] (37.7°), rounded outer corners, smooth inner elbow.
    offset(r = plate_corner_r) offset(delta = -plate_corner_r)
    offset(delta = -3.0) offset(r = 3.0)
    polygon([
        [0, 0], [plate_len, 0], [plate_len, plate_h_wing],
        [plate_ramp_x1, plate_h_wing], [plate_ramp_x0, plate_h_rect], [0, plate_h_rect],
    ]);
}

module countersink_cone(d_shaft, d_head, angle_deg, flush_recess = 0.3) {
    cs_h = (d_head - d_shaft) / (2 * tan(angle_deg / 2));
    translate([0, 0, -flush_recess])
        cylinder(d = d_head, h = flush_recess + 0.1);
    translate([0, 0, -flush_recess - cs_h])
        cylinder(d1 = d_shaft, d2 = d_head, h = cs_h + 0.01);
}

// Single source of truth for rear_pod's vertical Z=-29.5..0.0 silhouette.
// Right/lower wall pulls in snugly around Frame_Mid & Frame_Top (integrated
// right into both cylindrical spacer posts for maximum servo/arm clearance!)
// and continues straight along their 37° tangent line up to front_shell's
// concave flywheel arc (no reverse jog cut-out!).
module rear_pod_body_2d() {
    union() {
        // Keep everything left of X=80 exact (door seam, bay corner, spacer posts untouched)
        intersection() {
            rear_pod_body_raw_2d();
            translate([case_x0 - 1, case_y0 - 1])
                square([81.0 - (case_x0 - 1), (case_y1_wing - case_y0) + 2]);
        }
        // Soften only the upper-right 37°->flywheel-arc transition with a subtle R=2.5 mm fillet
        intersection() {
            offset(r = 2.5) offset(delta = -2.5) rear_pod_body_raw_2d();
            translate([80.0, case_y0 - 1])
                square([40.0, (case_y1_wing - case_y0) + 2]);
        }
    }
}

module rear_pod_body_raw_2d() {
    let(
        d    = frame_top_hole - frame_mid_hole,
        L    = norm(d),
        u    = d / L,
        n    = [u[1], -u[0]], // Outward normal toward servo/flywheel
        r    = spacer_od / 2,
        p0   = frame_mid_hole + r * n,
        y_hi = case_y1_wing + 1.0,
        x_hi = p0[0] + ((y_hi - p0[1]) / u[1]) * u[0]
    )
    intersection() {
        case_outer_2d();
        offset(delta = -4.0) offset(r = 4.0)
        union() {
            // Battery bay + lip-tab #4 rim (ends flush at bat_div_x + pod_wall = 35.5)
            translate([case_x0 - 1, case_y0 - 1])
                square([(bat_div_x + pod_wall) - (case_x0 - 1), (case_y1_main - case_y0) + 2]);
            // Structural web integrating Frame_Mid & Frame_Top tangentially straight to top wing
            hull() {
                translate([bat_div_x - 0.5, frame_mid_hole[1] - spacer_od / 2])
                    square([pod_wall + 0.5, case_y1_main - (frame_mid_hole[1] - spacer_od / 2) - 1.0]);
                translate(frame_mid_hole) circle(d = spacer_od);
                translate(frame_top_hole) circle(d = spacer_od);
                translate([54.0, y_hi - 0.1]) square([x_hi - 54.0, 0.1]);
            }
        }
    }
}


module lip_tab(def) {
    x = def[0]; y = def[1]; len = def[2];
    is_bottom = (y < (case_y0 + case_y1_main) / 2);
    // 45° inner transition gusset inside front_shell (Z=0..0.9) so tab prints
    // seamlessly with zero horizontal step when front_shell prints logo-face down!
    translate([x - len / 2, y - tab_t / 2, -tab_d_z])
        cube([len, tab_t, tab_d_z + 0.05]);
    hull() {
        translate([x - len / 2, y - tab_t / 2, 0.0])
            cube([len, tab_t, 0.1]);
        translate([x - len / 2, is_bottom ? case_y0 + wall - 0.5 : case_y1_main - wall, 0.85])
            cube([len, 0.5, 0.1]);
    }
}

module bot_alignment_nub(xc) {
    y_in  = case_y0 + bot_wall_t;           // -0.40 (flush with inner wall, 0.4 mm clear of plate)
    y_out = y_in - bot_nub_t_y;             // -1.20 (0.15 mm clear of notch outer wall -1.35)
    taper_z = 0.6;
    // Straight base Z=-1.2..0.1 + self-centering tapered tip Z=-1.8..-1.2 (0.0 mm² overhang!)
    translate([xc - bot_nub_w / 2, y_out, -(bot_nub_d_z - taper_z)])
        cube([bot_nub_w, bot_nub_t_y, (bot_nub_d_z - taper_z) + 0.1]);
    hull() {
        translate([xc - bot_nub_w / 2, y_out, -(bot_nub_d_z - taper_z) - 0.05])
            cube([bot_nub_w, bot_nub_t_y, 0.1]);
        translate([xc - bot_nub_w / 2 + 0.4, y_out + 0.25, -bot_nub_d_z])
            cube([bot_nub_w - 0.8, bot_nub_t_y - 0.25, 0.05]);
    }
}

// ============================================================================
// PART 2: FRONT SHELL (print logo-face down, ZERO supports!)
// ============================================================================
module front_shell() {
    led_pitch = led2_xy[0] - led1_xy[0];
    tower_h   = case_y1_main - led_tower_bot_y;

    union() {
        difference() {
            linear_extrude(height = case_z_end)
                case_outer_2d();

            // Main open cavity right up to thin 3.8 mm front wall (Z=27.2)
            // Leaves true 2.6 mm air gap under PCB back face (raised H1..H5 bosses added below!)
            translate([0, 0, -0.1])
                linear_extrude(height = z_front_inner + 0.1)
                    offset(delta = -wall) case_outer_2d();

            // Thin inner straight servo wall locally to servo_wall_t (2.0 mm -> X_inner=92.6)
            // and bottom wall to bot_wall_t (2.0 mm -> Y_inner=-0.4, snug 0.4 mm slip gap to
            // plate Y=0.0, matching rear_pod!), plus 0.4 mm slip relief at the plate's R=3.0
            // bottom-right corner (leaves >= 1.76 mm wall at the tangent point).
            translate([0, 0, -0.1])
                linear_extrude(height = z_front_inner + 0.1)
                    union() {
                        intersection() {
                            offset(delta = -servo_wall_t) case_outer_2d();
                            translate([servo_wall_xo - servo_wall_t - 5.0, case_y0 + bot_wall_t])
                                square([5.5, fw_cy - (case_y0 + bot_wall_t)]);
                        }
                        intersection() {
                            offset(delta = -bot_wall_t) case_outer_2d();
                            translate([case_x0 + wall, case_y0 + bot_wall_t])
                                square([(servo_wall_xo - bot_wall_t) - (case_x0 + wall), (wall - bot_wall_t) + 0.5]);
                        }
                        intersection() {
                            offset(delta = 0.4) plate_2d();
                            translate([85.0, case_y0 + 1.5])
                                square([10.0, 6.0]);
                        }
                    }

            // Compact OPB741WZ optical sensor opening (13.0 mm wide in Y x 6.0 mm deep in Z)
            translate([servo_wall_xo - 4.0, sensor_open_y0, -0.1])
                cube([16.0, sensor_open_w, sensor_open_z + 0.1]);

            // DC barrel jack on left ("power nipple") wall (100% solid wall beneath!)
            translate([case_x0 - 1.0, barrel_jack_left[0], barrel_jack_left[1]])
                rotate([0, 90, 0])
                    cylinder(d = barrel_jack_d, h = wall + 2.5);

            // SW1 button through-bore (flange sits cleanly inside 2.6 mm air gap!)
            translate([sw1_xy[0], sw1_xy[1], z_front_inner - 0.1])
                cylinder(d = btn_hole_d, h = front_wall_pcb + 1.0);

            // 5 blind PCB mounting holes at exact Gerber coords H1..H5
            // (cut through raised standoffs + into thin front wall, >= 0.8 mm margin!)
            for (h = pcb_mount_holes) {
                hole_d = (pcb_mount_mode == "insert") ? pcb_insert_d : pcb_pilot_d;
                hole_depth = (pcb_screw_len - pcb_thick) + 0.2;
                translate([pcb_x0 + h[0], pcb_y0 + h[1], z_pcb_back - 0.1])
                    cylinder(d = hole_d, h = hole_depth + 0.1);
            }

            // Top LED light-pipe through-holes (solid 2.0 mm black septum between them!)
            for (lp = [led1_xy, led2_xy])
                translate([lp[0], case_y1_main - wall - 0.5, z_led_center])
                    rotate([-90, 0, 0])
                        cylinder(d = led_hole_d, h = wall + 1.5);

            // 4 straight-through 82° tapered mounting bolts (no frame holes on logo face!)
            for (p = plate_holes) {
                translate([p[0], p[1], -0.2]) cylinder(d = plate_screw_d, h = case_z_end + 0.4);
                translate([p[0], p[1], case_z_end])
                    countersink_cone(plate_screw_d, plate_head_d, plate_csink_ang, 0.35);
            }

            // Bold 44 mm x 1.6 mm deep etched iR vector logo
            if (show_logo) {
                s = logo_target_h / logo_svg_raw_h;
                translate([logo_center_xy[0], logo_center_xy[1], case_z_end - logo_depth])
                    linear_extrude(height = logo_depth + 0.2)
                        scale([s, s])
                            translate([-logo_svg_raw_w / 2, -logo_svg_raw_h / 2])
                                import(logo_svg);
            }
        }

        // 4 continuous hollow mounting posts (straight through to plate)
        for (p = plate_holes) {
            difference() {
                translate([p[0], p[1], 0]) cylinder(d = plate_boss_d, h = z_front_inner + 0.1);
                translate([p[0], p[1], -0.2]) cylinder(d = plate_screw_d, h = z_front_inner + 0.5);
            }
        }

        // 5 RAISED PCB standoffs at H1..H5 + H2/H3 edge ribs (matches inside-board-profile-cutout.jpg!)
        // Holds PCB 2.6 mm off the recessed front floor so J1/J2/J4/J5 solder pins & SW1 float free!
        // H5 boss is trimmed flat on its SW1-facing side (h5_flat_r = 2.05) to clear button flange.
        difference() {
            union() {
                for (i = [0 : 4]) {
                    h = pcb_mount_holes[i];
                    translate([pcb_x0 + h[0], pcb_y0 + h[1], z_pcb_back])
                        if (i == 4) {
                            // Trim H5 boss on SW1 side (1.00 mm wall to pilot bore, 0.21 mm clear of D-flat flange)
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
                // Slim peninsula ribs tying H2 (bottom) & H3 (left) straight to outer walls
                translate([pcb_x0 + pcb_mount_holes[1][0] - 1.3, case_y0 + wall * 0.5, z_pcb_back])
                    cube([2.6, (pcb_y0 + pcb_mount_holes[1][1]) - (case_y0 + wall * 0.5), pcb_standoff_h + 0.2]);
                translate([case_x0 + wall * 0.5, pcb_y0 + pcb_mount_holes[2][1] - 1.3, z_pcb_back])
                    cube([(pcb_x0 + pcb_mount_holes[2][0]) - (case_x0 + wall * 0.5), 2.6, pcb_standoff_h + 0.2]);
            }
            for (h = pcb_mount_holes) {
                hole_d = (pcb_mount_mode == "insert") ? pcb_insert_d : pcb_pilot_d;
                hole_depth = (pcb_screw_len - pcb_thick) + 0.2;
                translate([pcb_x0 + h[0], pcb_y0 + h[1], z_pcb_back - 0.1])
                    cylinder(d = hole_d, h = hole_depth + 0.1);
            }
        }

        // Solid servo & OPB741WZ divider wall (wire-pass window removed — wires route above!)
        // Capped at Y=72.5 so raising case_y1_main preserves the ~5.5 mm wire gap under the wing ramp.
        translate([servo_div_x, case_y0 + wall * 0.5, 0])
            cube([1.8, (case_y1_main - 2.1) - (case_y0 + wall * 0.5), z_front_inner + 0.1]);

        // Dual-channel LED light-pipe guide tower (anchored straight down to z_front_inner!)
        difference() {
            translate([led1_xy[0] - 3.6, led_tower_bot_y, z_led_center - 2.8])
                cube([led_pitch + 7.2, tower_h - 0.5, (z_front_inner + 0.1) - (z_led_center - 2.8)]);
            for (lp = [led1_xy, led2_xy])
                translate([lp[0], led_tower_bot_y - 0.5, z_led_center])
                    rotate([-90, 0, 0])
                        cylinder(d = led_hole_d, h = tower_h + 1.5);
            translate([led1_xy[0] - 2.8, led_tower_bot_y - 0.1, z_led_center - 2.2])
                cube([led_pitch + 5.6, led_base_t + 0.4, 4.4]);
        }

        // 2 top inner alignment lip-tabs projecting -Z inside rear_pod's solid walls
        // (keeps battery_door tool-free removable and leaves zero broken notches!)
        for (d = lip_defs)
            lip_tab(d);

        // 2 small tapered bottom male alignment nubs (mate into rear_pod's open-inner notches!)
        for (xc = bot_nub_xs)
            bot_alignment_nub(xc);
    }
}

// Single source of truth for the curved 2.0 mm battery_door outer shell footprint
// (matched to case_outer_2d() across bottom R=7 curve & top 6.5 mm chamfer!).
module battery_door_shell_2d() {
    y0 = case_y0 + pod_wall + door_tol;       // -0.15
    y1 = case_y1_main - pod_wall - door_tol;  // 72.35
    intersection() {
        case_outer_2d();
        difference() {
            translate([case_x0 - 0.1, y0])
                square([8.2, y1 - y0]); // Reaches X=-0.4 past top chamfer inner curve (X=-0.66)
            offset(delta = -door_thick) case_outer_2d();
        }
    }
}

// ============================================================================
// PART 1: REAR BOX (100% support-free! Solid floor under battery bay,
//         full-wall top/bottom through-hole windows for battery_door tabs!)
// ============================================================================
module rear_pod() {
    difference() {
        union() {
            difference() {
                union() {
                    // Unified vertical body Z=-29.5..0.0 matching rear_pod_body_2d() everywhere.
                    // Eases smoothly along bolt axis, leveling at Y=67.5 (clears 700 peak Y=66.2).
                    translate([0, 0, pod_z_back])
                        linear_extrude(height = spacer_len + plate_thick)
                            rear_pod_body_2d();

                    // Full cylindrical bosses for BOTH integrated 26.5 mm spacers
                    for (sp = [frame_mid_hole, frame_top_hole])
                        translate([sp[0], sp[1], pod_z_back])
                            cylinder(d = spacer_od, h = spacer_len);
                }

                // Flush plate pocket (Z=-3.0..0) using true CNC contour + 0.4 mm slip clearance
                translate([0, 0, pod_z_plate - 0.1])
                    linear_extrude(height = plate_thick + 0.3)
                        offset(delta = 0.4) plate_2d();

                // Hollow entire area right of the battery divider (Z=-27.5..+0.5), keeping
                // the 2.0 mm back floor, exterior walls, plate-pocket rim, & lip-tab #4 wall.
                // Only the Frame_Mid & Frame_Top spacer posts are re-added inside.
                // Intersecting offset(-pod_wall) rear_pod_body_2d() with the plate pocket
                // keeps every inner wall vertical (0.0 mm² overhang) and leaves full depth
                // behind the plate for OPB741WZ backside screws.
                translate([0, 0, pod_z_back + pod_wall])
                    linear_extrude(height = (spacer_len + plate_thick) - pod_wall + 0.5)
                        intersection() {
                            offset(delta = -pod_wall) rear_pod_body_2d();
                            offset(delta = 0.4) plate_2d();
                            translate([bat_div_x + pod_wall, case_y0])
                                square([100.0, 100.0]);
                        }

                // Solid-floor battery bay (1.6 mm floor at Z=-29.5..-27.9 gives 5.4 mm headroom
                // between 19.5 mm pack and plate, clearing Case_BL/TL bolts safely!)
                translate([case_x0 - 0.5, case_y0 + pod_wall, pod_z_back + bat_floor_t])
                    cube([(bat_div_x - case_x0) + 0.5, (case_y1_main - case_y0) - 2 * pod_wall, (spacer_len + plate_thick) - bat_floor_t + 0.5]);

                // Full-depth curved opening pocket for battery_door's 2.0 mm outer shell
                // (lets the door drop flush onto Z=-29.5 across both bottom curve & top chamfer!)
                translate([0, 0, pod_z_back - 0.5])
                    linear_extrude(height = (spacer_len + plate_thick) + 1.0)
                        offset(delta = door_tol) battery_door_shell_2d();

                // Dual full-wall through-hole latch windows in bottom & top walls (Z=-7.80..-3.05).
                // 8.30 mm wide flat bridge prints cleanly without supports; clears the entire
                // 45° entry ramp (0.25 mm clear of wall-crossing!), stays strictly below plate
                // (Z=-3.0), and leaves 0.95 mm floor under bot_nub pocket (Z=-2.1, X=21.75..27.25).
                let (win_w = snap_win_tol_back + snap_btn_w + snap_barb_out / tan(snap_barb_ang_in) + snap_win_tol_front) {
                    // Bottom window:
                    translate([snap_bot_btn_x0 - snap_win_tol_back, case_y0 - 0.5, snap_win_z0])
                        cube([win_w, pod_wall + 1.0, snap_win_z1 - snap_win_z0]);
                    // Top window:
                    translate([snap_top_btn_x0 - snap_win_tol_back, case_y1_main - pod_wall - 0.5, snap_win_z0])
                        cube([win_w, pod_wall + 1.0, snap_win_z1 - snap_win_z0]);
                }

                // Explicit upward-facing receiver slot for front_shell top-right lip-tab (X=35..45, Y=71.15..72.35)
                // Top-left tab nests directly inside the battery bay wall with tab_tol clearance.
                let (d_top_r = lip_defs[1], slot_tol = 0.35)
                    translate([d_top_r[0] - d_top_r[2] / 2 - slot_tol, d_top_r[1] - tab_t / 2 - slot_tol, -tab_d_z - 0.6])
                        cube([d_top_r[2] + 2 * slot_tol, tab_t + 2 * slot_tol, tab_d_z + 0.8]);

                // Matching open-inner female alignment notches along rear_pod's bottom rim
                // (leaves 1.05 mm seamless outer wall; flat bottom at Z=-2.1 faces +Z UP -> 0.0 mm² overhang!)
                for (xc = bot_nub_xs)
                    translate([xc - bot_nub_w / 2 - bot_nub_tol_x, case_y0 + pod_wall - bot_nub_pocket_y, -bot_nub_pocket_z])
                        cube([bot_nub_w + 2 * bot_nub_tol_x, bot_nub_pocket_y + 0.1, bot_nub_pocket_z + 0.2]);

                // Dual floor-plane guide-rail slots + blind detent pockets (Z=-29.50..-27.90,
                // open on bed plate -> zero bridges on slots; tiny 4.4 x 0.95 mm pocket lip!).
                // Leaves 67 mm central solid floor (Y=2.60..69.60) and 1.05 mm solid outer walls!
                // Bottom slot & detent pocket:
                translate([case_x0 - 0.5, case_y0 + pod_wall, pod_z_back - 0.5])
                    cube([(floor_rail_bot_barb_x + 3.0) - (case_x0 - 0.5), floor_rail_slot_w, bat_floor_t + 0.55]);
                translate([floor_rail_bot_barb_x - 2.0, case_y0 + pod_wall - floor_rail_pocket_d, pod_z_back - 0.5])
                    cube([4.4, floor_rail_pocket_d + 0.15, bat_floor_t + 0.5]);
                // Top slot & detent pocket:
                translate([case_x0 - 0.5, case_y1_main - pod_wall - floor_rail_slot_w, pod_z_back - 0.5])
                    cube([(floor_rail_top_barb_x + 3.0) - (case_x0 - 0.5), floor_rail_slot_w, bat_floor_t + 0.55]);
                translate([floor_rail_top_barb_x - 2.0, case_y1_main - pod_wall - 0.15, pod_z_back - 0.5])
                    cube([4.4, floor_rail_pocket_d + 0.15, bat_floor_t + 0.5]);

                // Both Step-1 frame mounting bolt through-holes
                for (sp = [frame_mid_hole, frame_top_hole])
                    translate([sp[0], sp[1], pod_z_back - 0.5])
                        cylinder(d = spacer_bore_d, h = spacer_len + plate_thick + 1.0);
            }

            // Re-add thick cylindrical spacer walls right around Frame_Mid & Frame_Top
            for (sp = [frame_mid_hole, frame_top_hole]) {
                difference() {
                    translate([sp[0], sp[1], pod_z_back])
                        cylinder(d = spacer_od, h = spacer_len);
                    translate([sp[0], sp[1], pod_z_back - 0.5])
                        cylinder(d = spacer_bore_d, h = spacer_len + 1.0);
                }
            }

            // Solid gusset bridging the Frame_Top corner where the 37° diagonal wall meets
            // the round spacer barrel (Z=-29.5..-3.0, below plate pocket). Eliminates both
            // the slit behind the barrel and the triangular void in the servo-tab notch floor.
            intersection() {
                translate([0, 0, pod_z_back])
                    linear_extrude(height = spacer_len)
                        rear_pod_body_2d();
                translate([frame_top_hole[0] - spacer_od / 2, servo_tab_notch_y0, pod_z_back])
                    cube([servo_tab_notch_x1 - (frame_top_hole[0] - spacer_od / 2),
                          frame_top_hole[1] - servo_tab_notch_y0,
                          spacer_len]);
            }
        }

        // Stepped upward-facing clearance notch for Power HD 1501MG/1201MG upper mounting tab
        // (clears tab corner overlapping Frame_Top boss; 0.0 mm² overhang when printed back-face down)
        translate([servo_tab_notch_x0, servo_tab_notch_y0, servo_tab_notch_z0])
            cube([servo_tab_notch_x1 - servo_tab_notch_x0,
                  servo_tab_notch_y1 - servo_tab_notch_y0,
                  (pod_z_plate + 0.1) - servo_tab_notch_z0]);

        // Re-cut Frame_Top bore cleanly through the solid shelf backing
        translate([frame_top_hole[0], frame_top_hole[1], pod_z_back - 0.5])
            cylinder(d = spacer_bore_d, h = spacer_len + plate_thick + 1.0);
    }
}

// ============================================================================
// BATTERY DOOR: WIDE ±Y THROUGH-HOLE CLICK-TABS + HOLD-DOWN TABS
// ============================================================================
// Print outer-face down (X=-8.5 on Z=0): solid sleek door face lies flat while
// the inner X push-pad, twin battery hold-down finger tabs (holding both 18650
// cell crowns flat on rear_pod's floor away from Case_BL/TL bolts!), and dual
// ±Y click-tab arms rise straight up (use small build-plate supports only
// under the two 2.05 x 4.2 mm 90° locking shoulders at print Z=29 & 31 mm).
module snap_arm_2d(x_root, x_anchor, x_btn0, y_outer, dir_y) {
    // dir_y = -1 for bottom arm (button projects -Y), +1 for top arm (button projects +Y)
    // Single simple closed polygon (zero touching/collinear seams for clean CGAL extrusion).
    y_in_root  = y_outer - dir_y * snap_arm_t_root;
    y_in_tip   = y_outer - dir_y * snap_arm_t_tip;
    x_btn1     = x_btn0 + snap_btn_w;
    dx_in      = snap_barb_out / tan(snap_barb_ang_in); // 45° entry lead-in (~2.05 mm)
    x_ramp_end = x_btn1 + dx_in;
    x_tip      = x_ramp_end + 0.4;                      // Blunt 0.4 mm tip (no knife-edge)
    polygon([
        [x_root,         y_outer],
        [x_btn0,         y_outer],
        [x_btn0,         y_outer + dir_y * snap_barb_out],
        [x_btn1,         y_outer + dir_y * snap_barb_out],
        [x_ramp_end,     y_outer],
        [x_tip,          y_outer],
        [x_tip,          y_in_tip],
        [x_btn0,         y_in_tip],
        [x_anchor + 1.4, y_in_root],
        [x_anchor - 0.6, y_in_root - dir_y * 1.0],
        [x_root,         y_in_root - dir_y * 1.0],
    ]);
}

// Single simple closed polygon for rear floor-plane guide-rail + mild 45°/35° detent.
module floor_rail_2d(x_root, x_anchor, x_barb, y_outer, dir_y) {
    y_in      = y_outer - dir_y * floor_rail_t;
    hf        = floor_rail_barb_flat / 2;
    dx_out    = floor_rail_barb_out / tan(floor_rail_ang_out); // 1.05 mm (45° = support-free!)
    dx_in     = floor_rail_barb_out / tan(floor_rail_ang_in);  // 1.50 mm
    x_tip     = x_barb + hf + dx_in + 0.3;                     // Blunt 0.3 mm tip
    polygon([
        [x_root,               y_outer],
        [x_barb - hf - dx_out, y_outer],
        [x_barb - hf,          y_outer + dir_y * floor_rail_barb_out],
        [x_barb + hf,          y_outer + dir_y * floor_rail_barb_out],
        [x_barb + hf + dx_in,  y_outer],
        [x_tip,                y_outer],
        [x_tip,                y_in],
        [x_anchor + 1.2,       y_in],
        [x_anchor - 0.4,       y_in - dir_y * 0.8],
        [x_root,               y_in - dir_y * 0.8],
    ]);
}

module battery_door_mounted() {
    y0 = case_y0 + pod_wall + door_tol;       // -0.15
    y1 = case_y1_main - pod_wall - door_tol;  // 72.35
    z0 = pod_z_back;                          // -29.50 (flush on roller frame!)
    z1 = pod_z_front - 0.20;                  // -0.20  (flush under front_shell!)
    dh = z1 - z0;                             // 29.30 mm
    z_floor_top = pod_z_back + bat_floor_t;   // -27.90 (rear_pod solid floor top)
    z_tab_bot   = z_floor_top + bat_t_z + hold_tab_gap_z; // -8.20 (19.7 mm above floor!)
    x_door_in   = case_x0 + door_thick;       // -6.50

    difference() {
        union() {
            // Solid, sleek, 100% slot-free curved outer door face
            translate([0, 0, z0])
                linear_extrude(height = dh)
                    battery_door_shell_2d();

            // Inner X-retaining push-pad (Y=4..53: clears flexing bottom snap-arm at
            // Y=-0.15..1.45->2.50 AND leaves upper wire channel Y=53..72.35 wide open!)
            translate([x_door_in - 0.2, 4.0, z_floor_top + 0.4])
                cube([door_push_t + 0.2, 49.0, (z_tab_bot - 0.1) - (z_floor_top + 0.4)]);

            // Twin battery hold-down finger tabs (strictly between Case_BL & Case_TL!).
            // Extends straight +X over both 18650 cell crowns, clamping the pack flat
            // against rear_pod's floor so bolts above keep maximum headroom!
            for (yr = hold_tab_y_ranges) {
                tab_w = yr[1] - yr[0];
                translate([0, yr[1], 0])
                    rotate([90, 0, 0])
                        linear_extrude(height = tab_w)
                            polygon([
                                [x_door_in - 0.2,                 z_tab_bot],
                                [hold_tab_x1 - hold_tab_ramp_len, z_tab_bot],
                                [hold_tab_x1,                     z_tab_bot + hold_tab_ramp_dz],
                                [hold_tab_x1,                     z_tab_bot + hold_tab_h],
                                [x_door_in + 4.2,                 z_tab_bot + hold_tab_h],
                                [x_door_in - 0.2,                 z_tab_bot + hold_tab_h + 2.2],
                            ]);
            }

            // Dual ±Y through-hole click-tab arms (lock inside rear_pod wall windows!)
            // Root ends clip cleanly to case_outer_2d() so arm + fillet fuse seamlessly
            // into the curved/chamfered door face with zero floating root overhang!
            translate([0, 0, snap_arm_z0])
                linear_extrude(height = snap_arm_z1 - snap_arm_z0)
                    intersection() {
                        union() {
                            snap_arm_2d(snap_bot_root_x, snap_bot_anchor_x, snap_bot_btn_x0, y0, -1);
                            snap_arm_2d(snap_top_root_x, snap_top_anchor_x, snap_top_btn_x0, y1,  1);
                        }
                        union() {
                            case_outer_2d();
                            translate([-1.5, case_y0 - 2.0])
                                square([40.0, (case_y1_main - case_y0) + 4.0]);
                        }
                    }

            // Dual floor-plane guide-rails + mild 45°/35° detents (Z=-29.50..-28.05)
            // Ride inside rear_pod's 1.6 mm floor slots so the door slides in straight
            // with snug tension along both front & back edges (zero bolt-headroom loss!).
            translate([0, 0, floor_rail_z0])
                linear_extrude(height = floor_rail_z1 - floor_rail_z0)
                    intersection() {
                        union() {
                            floor_rail_2d(snap_bot_root_x, snap_bot_anchor_x, floor_rail_bot_barb_x, y0, -1);
                            floor_rail_2d(snap_top_root_x, snap_top_anchor_x, floor_rail_top_barb_x, y1,  1);
                        }
                        union() {
                            case_outer_2d();
                            translate([-1.5, case_y0 - 2.0])
                                square([40.0, (case_y1_main - case_y0) + 4.0]);
                        }
                    }
        }

        // Tool-free fingernail pull notch centered along rear (-Z) edge (0.0 mm² overhang!)
        translate([0, pull_notch_y1, 0])
            rotate([90, 0, 0])
                linear_extrude(height = pull_notch_y1 - pull_notch_y0)
                    polygon([
                        [case_x0 - 0.1,             z0 - 0.1],
                        [case_x0 + pull_notch_depth, z0 - 0.1],
                        [case_x0 + pull_notch_depth, z0 + pull_notch_h_z - pull_notch_depth],
                        [case_x0 - 0.1,             z0 + pull_notch_h_z],
                    ]);
    }
}

// Print orientation: outer flat left face down on Z = 0, centered nicely in X/Y!
module battery_door_part() {
    translate([0, 0, -case_x0])
        rotate([0, -90, 0])
            translate([0, -(case_y0 + case_y1_main) / 2, -(pod_z_back + pod_z_front) / 2])
                battery_door_mounted();
}

// ============================================================================
// CAPTIVE SW1 BUTTON PLUNGER (print flange-down, D-flat facing H5 boss)
// ============================================================================
module button_part() {
    stem_h = (pcb_standoff_h + front_wall_pcb - sw1_height - btn_gap_to_sw1) + btn_proud;
    union() {
        // Anti-rotation D-flat on flange (btn_flat_r=2.35 toward H5; Ø 6.0 elsewhere)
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
// DUAL CLEAR PETG LED LIGHT PIPE (in-assembly geometry vs flat horizontal print!)
// ============================================================================
// NOTE: Printing vertical rods creates ~148 horizontal layer interfaces that scatter
// almost all LED light. When part=="light_pipe" we lay it FLAT along Y (0 layer
// crossings along the beam!) — or better yet, cut two Ø 3.0 mm clear cast acrylic
// (PMMA) rods to ~18 mm length for optical-grade brightness!
module light_pipe_geom() {
    pitch   = led2_xy[0] - led1_xy[0];
    pipe_d  = led_hole_d - 2 * led_pipe_tol;                 // 2.9 mm
    tower_h = case_y1_main - led_tower_bot_y;                // 19.89 mm
    shaft_l = (tower_h - led_base_t) + led_dome_proud;

    union() {
        // Base height matches pipe_d so BOTH base and rods sit flat on Z=0 when printed!
        translate([-2.5, -pipe_d / 2, 0])
            cube([pitch + 5.0, pipe_d, led_base_t]);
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
    // Print FLAT on the build plate (rod axis horizontal!) so filament strands
    // run parallel to the LED light path with zero perpendicular layer lines!
    pipe_d = led_hole_d - 2 * led_pipe_tol;
    translate([0, 0, pipe_d / 2])
        rotate([-90, 0, 0])
            light_pipe_geom();
}

// ============================================================================
// QUICK-PRINT 2 mm FIT-CHECK TEMPLATE (print FIRST to verify all holes & arc!)
// ============================================================================
module template_part() {
    linear_extrude(height = 2.0) {
        difference() {
            case_outer_2d();
            for (p = plate_holes) translate(p) circle(d = plate_screw_d);
            translate(frame_mid_hole) circle(d = spacer_bore_d + 0.4);
            translate(frame_top_hole) circle(d = spacer_bore_d + 0.4);
            translate([70.2, 7.2]) square([21.3, 40.2]);     // Servo U-notch check
            for (h = pcb_mount_holes)                         // PCB H1..H5 check!
                translate([pcb_x0 + h[0], pcb_y0 + h[1]]) circle(d = 2.4);
            translate(sw1_xy) circle(d = 4.0);
            translate([led1_xy[0], case_y1_main - 2.0]) circle(d = 2.0);
            translate([led2_xy[0], case_y1_main - 2.0]) circle(d = 2.0);
        }
    }
}

// Helper positioning battery_door flush inside rear_pod's left wall
module place_battery_door(dx = 0) {
    translate([dx, 0, 0])
        battery_door_mounted();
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

    if (show_frame_bolts) {
        for (sp = [frame_mid_hole, frame_top_hole])
            color([0.2, 0.9, 0.35, 0.8])
                translate([sp[0], sp[1], pod_z_back - 4])
                    cylinder(d = 5.0, h = spacer_len + plate_thick + 8);
    }

    if (show_servo)
        color([0.12, 0.12, 0.14, 0.9]) {
            // Main body (40.7 x 20.5 x 39.5 mm) centered in plate U-notch (Y=27.3)
            translate([70.5, 6.95, -18.0]) cube([20.5, 40.7, 39.5]);
            // Mounting tabs (54.5 mm total span, 2.5 mm thick, flush against plate back Z=-5.5..-3.0)
            translate([70.5, 0.05, -5.5]) cube([20.5, 54.5, 2.5]);
        }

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

    if (show_battery)
        color([0.85, 0.90, 0.96, 0.92])
            translate([case_x0 + 3.7, case_y0 + pod_wall + 0.5, pod_z_back + bat_floor_t + 0.05])
                cube([bat_w_x, bat_l_y, bat_t_z]);

    if (show_pcb) {
        color([0.08, 0.50, 0.22, pcb_alpha])
            translate([pcb_x0, pcb_y0, z_pcb_comp]) cube([pcb_w, pcb_h, pcb_thick]);
        color([0.2, 1.0, 0.2, 0.9])
            translate([led1_xy[0], led1_xy[1], z_pcb_comp - 0.8]) cube([1.6, 0.8, 0.8], center = true);
        color([0.9, 0.9, 0.2, 0.9])
            translate([led2_xy[0], led2_xy[1], z_pcb_comp - 0.8]) cube([1.6, 0.8, 0.8], center = true);
    }

    if (show_flywheel)
        color([0.1, 0.1, 0.12, 0.3])
            translate([fw_cx, fw_cy, -flywheel_width * 0.55])
                cylinder(d = flywheel_dia, h = flywheel_width, $fn = 120);
}

// ============================================================================
// TOP-LEVEL DISPATCH
// ============================================================================
if (part == "front_shell") {
    color([0.16, 0.17, 0.20])
        if (print_oriented) {
            translate([0, case_y0 + case_y1_wing, case_z_end])
                rotate([180, 0, 0])
                    front_shell();
        } else {
            front_shell();
        }
} else if (part == "rear_pod") {
    color([0.22, 0.25, 0.30])
        if (print_oriented) {
            translate([0, 0, -pod_z_back])
                rear_pod();
        } else {
            rear_pod();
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
} else if (part == "template") {
    color([0.9, 0.45, 0.1])
        template_part();
} else if (part == "exploded") {
    mock_hardware();
    if (show_shell) color([0.16, 0.17, 0.20]) translate([0, 0, 30]) front_shell();
    if (show_rear_pod) color([0.22, 0.25, 0.30]) translate([0, 0, -26]) rear_pod();
    if (show_battery_door) color([0.35, 0.38, 0.43]) place_battery_door(dx = -24);
    if (show_button)
        color([0.32, 0.32, 0.36])
            translate([sw1_xy[0], sw1_xy[1], z_pcb_back + sw1_height + btn_gap_to_sw1 + 44])
                button_part();
    if (show_light_pipe)
        color([0.75, 0.95, 1.0, 0.7])
            translate([led1_xy[0], case_y1_main + 12, z_led_center])
                rotate([-90, 0, 0])
                    light_pipe_geom();
} else {
    mock_hardware();
    if (show_shell) color([0.16, 0.17, 0.20]) front_shell();
    if (show_rear_pod) color([0.22, 0.25, 0.30]) rear_pod();
    if (show_battery_door) color([0.35, 0.38, 0.43]) place_battery_door(dx = 0);
    if (show_button)
        color([0.32, 0.32, 0.36])
            translate([sw1_xy[0], sw1_xy[1], z_pcb_back + sw1_height + btn_gap_to_sw1])
                button_part();
    if (show_light_pipe)
        color([0.55, 1.0, 0.65, 0.85])
            translate([led1_xy[0], led_tower_bot_y, z_led_center])
                rotate([-90, 0, 0])
                    light_pipe_geom();
}
