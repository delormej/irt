// ============================================================================
// Inside Ride e-Motion IRT — OPTION 2: Taller Vertical Stack + Slide-In Plate (v2)
// ============================================================================
// EXPLORATION PROTOTYPE (no STLs generated yet — inspect in OpenSCAD F5!).
// Reference original: docs/case-cad/irt-case.scad
// Inspired by: docs/case-cad/small-plate-big-case.jpg
//
// Core idea:
//   Stack everything cleanly on the outside (Z > 0) with the bottom flush with
//   the plate (Y = 0) and the Rev B PCB ABOVE the on-edge Tenergy 31004 pack:
//     - Battery bay sits on its 19.5 mm narrow edge at Y = 2.6..24.1 (BELOW
//       Frame_Mid 39.0!) with a left-wall slide-in battery door ("power nipple"
//       side), keeping the case bottom flush with the plate at Y = 0.
//     - Rev B PCB sits at Y = 47.0..88.91 (ABOVE Frame_Mid 39.0 and LEFT of
//       Frame_Top 73.0!) with a FULL 34.0 mm of connector/wire headroom!
//     - BOTH 27.5 mm spacers (spacers.jpg) are printed directly onto the back
//       of the case, and BOTH frame bolts (Frame_Mid & Frame_Top) are 100%
//       accessible straight from the front logo face via deep recessed tunnels!
//     - The metal backing plate slides cleanly into a bottom/rear U-slot and is
//       sandwiched solidly onto the roller frame by those 2 bolts (no extra screws!).
//     - Ultra-short ~3.5 mm dual clear PETG LED light pipes directly on top!
//     - Still ~44 mm narrower and ~17 mm shorter than big-case (104 x 92.5 mm vs
//       148.5 x 109.6 mm) and keeps total front depth to 43.4 mm (+4.0 mm for on-edge pack)!
//
// Coordinate frame (assembled, facing logo side, flywheel drum on right):
//   X = 0    : left edge of metal backing plate  (+X -> toward flywheel)
//   Y = 0    : bottom edge of metal backing plate (+Y -> up)
//   Z = 0    : front face of metal backing plate (+Z -> toward viewer)
//   Z = -3.0 : back face of metal backing plate (captured inside slide-in slot)
//   Z = -30.5: steel roller-frame side triangle (27.5 mm integrated spacers!)
// ============================================================================

part = "assembly"; // "assembly" | "exploded" | "shell" | "battery_door"

// ---------------------------- OPTIONS ---------------------------------------
show_logo         = true;
$fn               = 48;

// Visibility toggles (Window -> Customizer)
show_shell        = true;
show_battery_door = true;
show_button       = true;
show_light_pipe   = true;
show_plate        = true;   // Translucent by default so you see slide-in retention
show_pcb          = false;  // Set true to verify Frame_Mid & Frame_Top clear PCB!
show_battery      = true;
show_servo        = true;
show_sensor       = true;
show_flywheel     = true;
show_frame_bolts  = true;   // Highlights BOTH unobstructed green front-access bolts!
plate_alpha       = 0.85;   // Nearly solid so plate reads clearly as the back cover (set 0.25 to peek through)
pcb_alpha         = 0.35;

// ---------------------------- PLATE, SPACERS & DRUM -------------------------
plate_len         = 91.5;
plate_h_rect      = 66.0;
plate_h_wing      = 80.0;
plate_thick       = 3.0;
spacer_len        = 27.5;   // Measured (User): spacers.jpg
spacer_od         = 13.0;
spacer_bore_d     = 5.2;    // Clearance for frame mounting bolt (~#10 / M5)
spacer_access_d   = 10.5;   // Deep front socket-driver access tunnel (BOTH bolts!)
frame_mid_hole    = [45.6, 39.0];
frame_top_hole    = [73.0, 57.8];
plate_holes = [
    [ 6.2,  6.5], [ 5.5, 62.5], [64.2,  7.0], [62.8, 59.5],
];

// Flywheel / eddy-current drum
flywheel_dia       = 152.4;
flywheel_clearance = 3.0;
flywheel_width     = 52.0;
concave_r          = flywheel_dia / 2 + flywheel_clearance;
outer_waist_x      = 95.5;
fw_cy              = 45.0;
fw_cx              = outer_waist_x + concave_r;

// ---------------------------- ENVELOPE (FLUSH BOTTOM + ON-EDGE BATTERY) ----
wall               = 2.6;
pcb_comp_clear     = 34.0;  // Clears 38 mm on-edge battery (Z=0.8..40.8) + 2.6 mm front wall!
pcb_thick          = 1.6;
front_wall_pcb     = 7.8;   // 7 mm PCB screws + 1.6 mm deep logo (>= 0.8 mm margin)
pcb_pocket_depth   = 2.0;
corner_r           = 4.0;
top_chamfer        = 8.0;

case_x0            = -8.5;  // Left ("power nipple") wall
case_y0            = 0.0;   // Flush with bottom edge of metal backing plate (Y = 0)
case_y1            = 92.5;  // Compact 92.5 mm total height (vs 109.6 mm big-case!)

z_pcb_comp         = pcb_comp_clear;                 // 34.0
z_pcb_back         = z_pcb_comp + pcb_thick;         // 35.6
z_pocket_rim       = z_pcb_back - pcb_pocket_depth;  // 33.6
case_z_end         = z_pcb_back + front_wall_pcb;    // 43.4
z_led_center       = z_pcb_comp - 0.6;               // 33.4

// ---------------------------- REV B PCB (ABOVE Frame_Mid, LEFT OF Frame_Top!)
pcb_w              = 59.944;
pcb_h              = 41.910;
pcb_x0             = 4.0;   // Right edge = 63.94 (clears Frame_Top 73.0 by 9.1 mm!)
pcb_y0             = 47.0;  // Bottom = 47.0 (clears Frame_Mid 39.0 by 8.0 mm!)
pcb_tol            = 0.35;
pcb_mount_holes = [
    [57.404,  2.540], [21.057,  2.718], [ 6.452, 19.228],
    [ 2.540, 39.370], [57.404, 39.370],
];
sw1_xy             = [pcb_x0 + 51.054, pcb_y0 + 39.665]; // [55.05, 86.67] top-right!
led1_xy            = [pcb_x0 + 32.258, pcb_y0 + 38.729]; // [36.26, 85.73] top edge!
led2_xy            = [pcb_x0 + 37.465, pcb_y0 + 38.729]; // [41.47, 85.73] top edge!

// ---------------------------- ON-EDGE BATTERY BAY (BELOW Frame_Mid!) -------
// Oriented 72 (X) x 19.5 (Y) x 38 (Z) so bottom stays flush at Y = 0 and top
// of the 2 mm divider (26.1) clears Frame_Mid sleeve (31.95) by 5.85 mm!
bat_l              = 72.0;  // Tenergy 31004 length (X)
bat_w              = 38.0;  // Tenergy 31004 width (Z, on edge)
bat_t              = 19.5;  // Tenergy 31004 thickness (Y)
bat_y0             = wall;  // 2.6: rests directly on bottom wall (top = 24.1, divider = 26.1)
bat_h              = 21.5;  // 19.5 + 2.0 mm clearance
bat_z0             = 0.8;   // 0.8 mm rear ledge over plate; front wall = 43.4 - 40.8 = 2.6 mm
bat_slot_z         = 40.0;  // 38.0 + 2.0 mm clearance (Z = 0.8..40.8)
bat_x_end          = 67.5;  // Stops cleanly before servo U-notch (70.2 mm)!

// ---------------------------- LOGO, BUTTON, JACK ----------------------------
logo_svg           = "ir-logo-icon.svg";
logo_target_h      = 38.0;
logo_depth         = 1.6;
logo_center_xy     = [20.5, 23.5]; // Bold left placement (Y=4.5..42.5), clear of Frame_Mid tunnel!
logo_svg_raw_w     = 102.7617;
logo_svg_raw_h     = 108.8086;

barrel_jack_d      = 8.2;
barrel_jack_left   = [60.0, 16.0]; // [Y, Z] on left ("power nipple") wall, beside PCB!

// ============================================================================
// MODULES
// ============================================================================
module case_outer_2d() {
    difference() {
        offset(r = corner_r) offset(delta = -corner_r)
        polygon([
            [case_x0,               case_y0],
            [fw_cx,                 case_y0],
            [fw_cx,                 case_y1],
            [case_x0 + top_chamfer, case_y1],
            [case_x0,               case_y1 - top_chamfer],
        ]);
        translate([fw_cx, fw_cy])
            circle(r = concave_r, $fn = 160);
    }
}

module shell_part() {
    difference() {
        union() {
            linear_extrude(height = case_z_end)
                case_outer_2d();

            // Rear skirt around LEFT edge + TOP edge (X=0..56.5) creating a clean
            // slide-in pocket for the metal backing plate (plate slides in from the BOTTOM!)
            translate([case_x0, case_y0, -plate_thick - 0.5])
                cube([wall + 6.0, case_y1 - case_y0, plate_thick + 0.5]);
            // Top retention lip matching plate's 66 mm straight edge (clears wing taper!)
            translate([case_x0, plate_h_rect + 0.3, -plate_thick - 0.5])
                cube([56.5 - case_x0, 4.0, plate_thick + 0.5]);

            // Integrated 27.5 mm printed spacers at Frame_Mid & Frame_Top
            // (replaces separate spacers.jpg completely!)
            for (sp = [frame_mid_hole, frame_top_hole])
                translate([sp[0], sp[1], -plate_thick - spacer_len])
                    cylinder(d = spacer_od, h = spacer_len + plate_thick);
        }

        // Hollow front cavity (34 mm PCB headroom!)
        translate([0, 0, -0.1])
            linear_extrude(height = z_pocket_rim + 0.1)
                offset(delta = -wall) case_outer_2d();

        // Deepened on-edge battery bay pocket + left-wall slide-in door opening
        // (Z = 0.8..40.8, leaving 2.6 mm front wall and 1.0 mm behind 1.6 mm logo)
        translate([case_x0 - 0.5, bat_y0, bat_z0])
            cube([bat_x_end - (case_x0 - 0.5), bat_h, bat_slot_z]);

        // 2 mm recessed PCB pocket (Y = 47.0..88.91)
        translate([pcb_x0 - pcb_tol, pcb_y0 - pcb_tol, z_pocket_rim - 0.05])
            cube([pcb_w + 2 * pcb_tol, pcb_h + 2 * pcb_tol, pcb_pocket_depth + 0.05]);

        // Slide-in plate slot on rear skirt (captures X=0.. plate cleanly!)
        translate([-0.3, -0.3, -plate_thick - 0.3])
            cube([plate_len + 1.0, plate_h_rect + 0.6, plate_thick + 0.4]);

        // Servo shaft slot & OPB741WZ optical sensor viewing window on concave edge
        translate([outer_waist_x - 6.0, 6.5, -0.1]) cube([25.0, 41.5, 4.1]);
        translate([outer_waist_x - 4.0, 61.0, -0.1]) cube([25.0, 16.5, 21.1]);

        // DC barrel jack on left ("power nipple") wall, beside PCB!
        translate([case_x0 - 1.0, barrel_jack_left[0], barrel_jack_left[1]])
            rotate([0, 90, 0])
                cylinder(d = barrel_jack_d, h = wall + 2.5);

        // SW1 button bore + captive counterbore (top-right corner!)
        translate([sw1_xy[0], sw1_xy[1], z_pcb_back - 0.1])
            cylinder(d = 7.5, h = 2.4);
        translate([sw1_xy[0], sw1_xy[1], z_pcb_back])
            cylinder(d = 4.8, h = front_wall_pcb + 1.0);

        // 5 blind PCB mounting holes (7 mm screws)
        for (h = pcb_mount_holes)
            translate([pcb_x0 + h[0], pcb_y0 + h[1], z_pcb_back - 0.1])
                cylinder(d = 1.85, h = 5.7);

        // Ultra-short top LED holes (right above PCB top edge Y=88.91 -> wall at 92.5!)
        for (lp = [led1_xy, led2_xy])
            translate([lp[0], case_y1 - wall - 1.8, z_led_center])
                rotate([-90, 0, 0])
                    cylinder(d = 3.2, h = wall + 2.5);

        // BOTH deep front-face bolt access tunnels (Frame_Mid & Frame_Top — 100% CLEAR!)
        for (sp = [frame_mid_hole, frame_top_hole]) {
            translate([sp[0], sp[1], -plate_thick - spacer_len - 0.5])
                cylinder(d = spacer_bore_d, h = spacer_len + plate_thick + 0.7);
            // Wide front socket-driver access tunnel down to plate clamping face (Z=0)
            translate([sp[0], sp[1], 4.0])
                cylinder(d = spacer_access_d, h = case_z_end);
            translate([sp[0], sp[1], -0.1])
                cylinder(d = spacer_bore_d, h = 4.3);
        }

        // Bold 42 mm x 1.6 mm deep etched iR logo
        if (show_logo) {
            s = logo_target_h / logo_svg_raw_h;
            translate([logo_center_xy[0], logo_center_xy[1], case_z_end - logo_depth])
                linear_extrude(height = logo_depth + 0.2)
                    scale([s, s])
                        translate([-logo_svg_raw_w / 2, -logo_svg_raw_h / 2])
                            import(logo_svg);
        }
    }

    // Rear back cover sealing the left strip outside the plate (X < 0) and the
    // upper PCB/wing zone above the plate (Y=66/80..92.5), clipped cleanly to
    // case_outer_2d() and keeping the left-wall battery door opening unobstructed.
    difference() {
        linear_extrude(height = wall)
            intersection() {
                case_outer_2d();
                difference() {
                    translate([case_x0 - 1, case_y0 - 1])
                        square([130, case_y1 - case_y0 + 2]);
                    polygon([
                        [0, 0], [plate_len + 15, 0], [plate_len + 15, plate_h_wing],
                        [70.5, plate_h_wing], [56.5, plate_h_rect], [0, plate_h_rect],
                    ]);
                }
            }
        translate([case_x0 - 0.5, bat_y0, bat_z0])
            cube([wall + 6.5, bat_h, bat_slot_z]);
    }

    // Internal horizontal divider shelf separating battery bay (Y <= 24.1) from PCB & Frame_Mid!
    difference() {
        translate([case_x0 + wall, bat_y0 + bat_h, 0])
            cube([bat_x_end - (case_x0 + wall), 2.0, bat_z0 + bat_slot_z + 0.5]);
        // Wire pass-through slot for battery extension lead up to PCB J2
        translate([22.0, bat_y0 + bat_h - 0.5, 10.0])
            cube([14.0, 3.0, 12.0]);
    }
    // Right divider separating battery from servo
    translate([bat_x_end, case_y0 + wall, 0])
        cube([1.8, (bat_y0 + bat_h + 2.0) - (case_y0 + wall), bat_z0 + bat_slot_z + 0.5]);

    // Deep hollow structural sleeves enclosing Frame_Mid & Frame_Top access tunnels
    for (sp = [frame_mid_hole, frame_top_hole]) {
        difference() {
            translate([sp[0], sp[1], 0])
                cylinder(d = spacer_access_d + 3.6, h = z_pocket_rim + 0.1);
            translate([sp[0], sp[1], 4.0])
                cylinder(d = spacer_access_d, h = z_pocket_rim + 0.5);
            translate([sp[0], sp[1], -0.2])
                cylinder(d = spacer_bore_d, h = 4.4);
        }
    }
}

module battery_door_part() {
    color([0.38, 0.42, 0.48])
    translate([case_x0 - 2.0, bat_y0 + 0.3, bat_z0 + 0.3])
        cube([2.0, bat_h - 0.6, bat_slot_z - 0.6]);
}

module mock_hardware() {
    if (show_plate)
        color([0.16, 0.17, 0.19, plate_alpha])
        translate([0, 0, -plate_thick])
        linear_extrude(height = plate_thick)
        difference() {
            polygon([[0,0],[plate_len,0],[plate_len,plate_h_wing],[70.5,plate_h_wing],[56.5,plate_h_rect],[0,plate_h_rect]]);
            translate([70.2, 7.2]) square([22.0, 40.2]);
            for (p = plate_holes) translate(p) circle(d = 4.0);
            translate(frame_mid_hole) circle(d = 5.5);
            translate(frame_top_hole) circle(d = 5.5);
        }

    // Highlight BOTH unobstructed front-accessible frame spacer bolts in GREEN!
    if (show_frame_bolts) {
        for (sp = [frame_mid_hole, frame_top_hole])
            color([0.2, 0.9, 0.35, 0.7])
                translate([sp[0], sp[1], -plate_thick - spacer_len - 4])
                    cylinder(d = 5.0, h = spacer_len + plate_thick + case_z_end + 8);
    }

    if (show_servo)
        color([0.12, 0.12, 0.14, 0.9])
            translate([70.5, 7.5, -18.0]) cube([20.5, 40.0, 39.5]);
    if (show_sensor)
        color([0.08, 0.08, 0.1, 0.95])
            translate([80.0, 62.5, 0.5]) cube([14.0, 15.0, 5.5]);
    if (show_battery)
        color([0.85, 0.90, 0.96, 0.92])
            translate([-5.5, bat_y0 + 1.0, bat_z0 + 1.0])
                cube([bat_l, bat_t, bat_w]);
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
// DISPATCH
// ============================================================================
if (part == "shell") {
    color([0.16, 0.17, 0.20]) shell_part();
} else if (part == "battery_door") {
    battery_door_part();
} else if (part == "exploded") {
    mock_hardware();
    if (show_shell) color([0.16, 0.17, 0.20]) translate([0, 0, 28]) shell_part();
    if (show_battery_door) translate([-24, 0, 28]) battery_door_part();
} else {
    mock_hardware();
    if (show_shell) color([0.16, 0.17, 0.20]) shell_part();
    if (show_battery_door) battery_door_part();
    if (show_button)
        color([0.35, 0.35, 0.38])
            translate([sw1_xy[0], sw1_xy[1], z_pcb_back + 1.55]) cylinder(d = 4.2, h = 7.8);
    if (show_light_pipe)
        color([0.55, 1.0, 0.65, 0.85])
            for (lp = [led1_xy, led2_xy])
                translate([lp[0], pcb_y0 + pcb_h + 0.5, z_led_center])
                    rotate([-90, 0, 0]) cylinder(d = 2.9, h = case_y1 - (pcb_y0 + pcb_h) + 0.3);
}
