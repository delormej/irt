// ============================================================================
// Inside Ride e-Motion Magnet Calibration — Lightweight Reference Sheet (v2)
// ============================================================================
// Fast (~10-15 min, ~6 g), zero-support flat test print to verify servo
// positions, leading-edge alignment, line/label readability, and servo body
// fit BEFORE printing the full-height tabletop cradle stand (magnet_cal_jig.scad).
//
// How to use:
//   1. Print flat on z = 0 (optionally swap filament color right above
//      z = sheet_h, i.e. 2.0 mm, for crisp high-contrast lines & numbers).
//   2. Slide the open +X servo U-fork horizontally from the left (-X) onto the
//      exposed upper Power HD 1201MG housing (right under the magnet arm, well
//      above the 5.0 mm mounting screws).
//   3. Command 800, 1000, 1150, 1300 us (and 700 / 1400) and check that the
//      arm's straight leading edge tracks every full-length line cleanly.
//      If off, tweak edge_angle_800 and/or deg_per_us here, re-test, then
//      copy the verified numbers into magnet_cal_jig.scad.
//   4. Also check the U-fork fit on the servo body (servo_l = 40.7, servo_w =
//      20.5 + 0.30 clearance per side). Small embossed notches on the +Y (800)
//      arm mark the 13 mm wire U-channel bounds (x = +/-6.5 mm) so you can
//      confirm the strain-relief boot sits cleanly centered inside.
//
// Parameters intentionally mirror magnet_cal_jig.scad verbatim so any tuned
// value copies straight over.
//
// Compatibility: OpenSCAD 2021.01+
// ============================================================================

/* [Render / Export Mode] */
// "sheet" = flat printable test card at z = 0; "preview" = with ghost hardware
part = "sheet"; // [sheet, preview]

// Magnet arm angle (us) shown when part == "preview"
preview_arm_us = 1150; // [700:50:1400]

// Label & line relief style ("embossed" supports 1-swap 2-color printing!)
label_style = "embossed"; // [embossed, debossed]

// Base sheet thickness (mm); 2.0 mm = 10 layers @ 0.20 mm (rigid & very fast)
sheet_h = 2.0;

// Relief height (embossed) or groove depth (debossed); 0.6 mm = 3 layers @ 0.2
relief_depth = 0.6;

/* [Scale & Legibility — Copy Directly To/From magnet_cal_jig.scad] */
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

/* [Calibration Sweep — Tune Here First, Then Copy to magnet_cal_jig.scad] */
// Servo travel sensitivity (deg per microsecond; ~0.0785 = 78.5 deg / 1000 us)
deg_per_us = 0.0785;
// Straight leading-edge angle at 800 us (deg downward/CCW from horizontal -X)
edge_angle_800 = 0.5;

/* [Servo — Power HD 1201MG (Mirrors magnet_cal_jig.scad)] */
servo_w = 20.5;
servo_l = 40.7;
servo_shaft_from_near = 10.25;
servo_fit_clear = 0.30;
// Backing plate -X edge overhang (marked by tick on the sheet edges)
plate_edge_overhang = 2.5;
// Open wire U-channel width on +Y ("800") face (marked by notches on +Y fork arm)
wire_slot_w = 13.0;
// Thickness of the two U-fork alignment arms wrapping +Y and -Y servo faces
fork_arm_w = 3.2;

/* [Teardrop Magnet Arm & Sheet Footprint (From servo-arm.jpg: 55x22/33 mm)] */
arm_center_dist = 28.5;
arm_pivot_r = 11.0;
arm_mag_r = 16.5;
magnet_dia = 19.05;
line_end_t = 52.0;
label_t = 63.0;
deck_r_out = 76.0;
deck_corner_r = 4.0;

/* [Mesh Resolution] */
$fn = 96;

// ============================================================================
// Derived Constants
// ============================================================================
servo_x_min  = -servo_w / 2;                              // -10.25
servo_x_max  =  servo_w / 2;                              // +10.25
servo_y_max  =  servo_shaft_from_near;                    // +10.25 (near / 800)
servo_y_min  =  servo_shaft_from_near - servo_l;          // -30.45 (far / 1400)
plate_edge_x =  servo_x_min - plate_edge_overhang;        // -12.75

pkt_x_min    =  servo_x_min - servo_fit_clear;            // -10.55
pkt_x_max    =  servo_x_max + servo_fit_clear;            // +10.55
pkt_y_min    =  servo_y_min - servo_fit_clear;            // -30.75
pkt_y_max    =  servo_y_max + servo_fit_clear;            // +10.55

function edge_angle(us)   = edge_angle_800 + (us - 800) * deg_per_us;
function alpha_taper()    = asin((arm_mag_r - arm_pivot_r) / arm_center_dist);
function center_angle(us) = edge_angle(us) + alpha_taper();
function pol(r, deg)      = [-r * cos(deg), -r * sin(deg)];
function lead_p0(th)      = [-arm_pivot_r * sin(th), arm_pivot_r * cos(th)];
function lead_dir(th)     = [-cos(th), -sin(th)];
function lead_pt(us, t)   = lead_p0(edge_angle(us)) + t * lead_dir(edge_angle(us));
function is_in_list(val, lst) = len([for (x = lst) if (abs(x - val) < 0.01) 1]) > 0;

deck_ang_min = edge_angle(arc_min_us) - 10.5;
deck_ang_max = edge_angle(arc_max_us) + 12.5;

echo("=== Magnet Cal Reference Sheet ===");
echo(str("Sheet size: base=", sheet_h, " mm, total=",
         label_style == "embossed" ? sheet_h + relief_depth : sheet_h, " mm"));
echo(str("Color swap height (embossed): Z = ", sheet_h, " mm"));
echo(str("U-fork pocket: X=[", pkt_x_min, ", ", pkt_x_max, "] Y=[", pkt_y_min, ", ", pkt_y_max, "]"));
echo(str("Leading edge angles: 700=", round(edge_angle(700)*10)/10,
         " 800=", round(edge_angle(800)*10)/10,
         " 1000=", round(edge_angle(1000)*10)/10,
         " 1150=", round(edge_angle(1150)*10)/10,
         " 1300=", round(edge_angle(1300)*10)/10,
         " 1400=", round(edge_angle(1400)*10)/10, " deg"));

assert(sheet_h >= 1.2, "sheet_h must be >= 1.2 mm for rigid handling!");
assert(relief_depth < sheet_h, "relief_depth must be < sheet_h for debossed mode!");

// ============================================================================
// 2D Geometry
// ============================================================================
module line_seg_2d(p0, p1, w) {
    hull() {
        translate(p0) circle(d = w, $fn = 20);
        translate(p1) circle(d = w, $fn = 20);
    }
}

module leading_edge_ray_2d(us, w, t_start, t_end) {
    line_seg_2d(lead_pt(us, t_start), lead_pt(us, t_end), w);
}

// Gauge fan silhouette identical to magnet_cal_jig.scad
module deck_fan_2d() {
    steps = 72;
    outer_pts = [
        for (i = [0 : steps])
            pol(deck_r_out, deck_ang_min + (deck_ang_max - deck_ang_min) * i / steps)
    ];
    p_top_ref = [pkt_x_min, max(pkt_y_max + fork_arm_w, 28.0)];
    p_bot_ref = [pkt_x_min, min(pkt_y_min - fork_arm_w, -48.0)];
    intersection() {
        offset(r = deck_corner_r) offset(delta = -deck_corner_r)
            polygon(concat([p_top_ref], outer_pts, [p_bot_ref]));
        translate([-120, -120])
            square([120 + pkt_x_min, 240]);
    }
}

// Complete 2D silhouette: gauge fan + open +X servo alignment U-fork
module sheet_outline_2d() {
    union() {
        deck_fan_2d();
        // Near (+Y / 800) alignment fork arm (runs flush along servo +Y face)
        translate([pkt_x_min - 0.1, pkt_y_max])
            square([(pkt_x_max - pkt_x_min) + 0.1, fork_arm_w]);
        // Far (-Y / 1400) alignment fork arm (runs flush along servo -Y face)
        translate([pkt_x_min - 0.1, pkt_y_min - fork_arm_w])
            square([(pkt_x_max - pkt_x_min) + 0.1, fork_arm_w]);
    }
}

// Markings & labels identical to magnet_cal_jig.scad + fit-check fiducials
module sheet_marks_2d() {
    arc_r_ref = norm(lead_pt(1000, line_end_t));
    p_lo = lead_pt(arc_min_us, line_end_t);
    p_hi = lead_pt(arc_max_us, line_end_t);
    a_lo = atan2(-p_lo[1], -p_lo[0]);
    a_hi = atan2(-p_hi[1], -p_hi[0]);

    union() {
        // Leading-edge tangent lines & ticks
        intersection() {
            offset(delta = -1.6) deck_fan_2d();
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

        // Thin outer framing arc
        steps = 64;
        arc_pts_out = [for (i = [0 : steps]) pol(arc_r_ref + 0.55, a_lo + (a_hi - a_lo) * i / steps)];
        arc_pts_in  = [for (i = [steps : -1 : 0]) pol(arc_r_ref - 0.55, a_lo + (a_hi - a_lo) * i / steps)];
        polygon(concat(arc_pts_out, arc_pts_in));

        // Large bold labels straight along each leading-edge ray
        for (us = major_positions) {
            th = edge_angle(us);
            translate(lead_pt(us, label_t))
                rotate(th)
                    text(str(us), size = 6.2, font = "Liberation Sans:style=Bold",
                         halign = "center", valign = "center");
        }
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

        // Compact reference legend stamped with current calibration parameters
        translate([-30.5, 22.8])
            text(str("REF · ", tick_step_us, "us · ", deg_per_us, " d/us"),
                 size = 2.4, font = "Liberation Sans:style=Bold",
                 halign = "center", valign = "center");
        translate([-30.0, -40.5])
            rotate(edge_angle(1400))
                text(str("800=", edge_angle_800, " deg"),
                     size = 2.6, font = "Liberation Sans:style=Bold",
                     halign = "center", valign = "center");

        // Fiducial ticks on +Y (800) fork arm showing 13 mm wire U-channel bounds
        for (wx = [-wire_slot_w / 2, wire_slot_w / 2]) {
            line_seg_2d([wx, pkt_y_max + 0.5], [wx, pkt_y_max + fork_arm_w - 0.5], 0.9);
        }

        // Fiducial tick marking backing plate -X edge overhang (plate_edge_x)
        line_seg_2d([plate_edge_x, pkt_y_max + 0.5], [plate_edge_x, pkt_y_max + 4.0], 0.8);
        line_seg_2d([plate_edge_x, pkt_y_min - 0.5], [plate_edge_x, pkt_y_min - 4.0], 0.8);
    }
}

// ============================================================================
// 3D Printable Reference Sheet
// ============================================================================
module reference_sheet_3d() {
    if (label_style == "embossed") {
        linear_extrude(height = sheet_h)
            sheet_outline_2d();
        translate([0, 0, sheet_h - 0.05])
            linear_extrude(height = relief_depth + 0.05)
                sheet_marks_2d();
    } else {
        difference() {
            linear_extrude(height = sheet_h)
                sheet_outline_2d();
            translate([0, 0, sheet_h - relief_depth])
                linear_extrude(height = relief_depth + 0.2)
                    sheet_marks_2d();
        }
    }
}

// ============================================================================
// Preview Ghost (Shows Sheet Slipped onto Upper Servo Body Below Magnet Arm)
// ============================================================================
module preview_hardware() {
    // Sheet positioned near top of upper servo case (z = 10.2..12.2 mm)
    z_sheet = 10.2;
    translate([0, 0, z_sheet]) {
        color([0.22, 0.24, 0.28])
            difference() {
                linear_extrude(height = sheet_h)
                    sheet_outline_2d();
                if (label_style == "debossed") {
                    translate([0, 0, sheet_h - relief_depth])
                        linear_extrude(height = relief_depth + 0.2)
                            sheet_marks_2d();
                }
            }
        if (label_style == "embossed") {
            color([0.98, 0.98, 0.98])
                translate([0, 0, sheet_h - 0.02])
                    linear_extrude(height = relief_depth + 0.02)
                        sheet_marks_2d();
        }
    }

    // Servo body + shaft + wire indicator
    color([0.10, 0.10, 0.12, 0.85])
        translate([servo_x_min, servo_y_min, 12.2 - 39.5])
            cube([servo_w, servo_l, 39.5]);
    color([0.90, 0.45, 0.10, 0.90])
        translate([-2.5, servo_y_max + 4.4, 12.2 - 37.0])
            cube([5.0, 10.0, 2.2]);

    // Teardrop magnet arm at preview_arm_us (bottom at z = 13.5 mm)
    rotate(center_angle(preview_arm_us)) {
        color([0.16, 0.18, 0.22, 0.65])
            difference() {
                translate([0, 0, 13.5])
                    linear_extrude(height = 11.0)
                        hull() {
                            circle(r = arm_pivot_r);
                            translate([-arm_center_dist, 0])
                                circle(r = arm_mag_r);
                        }
                translate([0, 0, 13.0])
                    cylinder(d = 7.0, h = 12.0);
                translate([-arm_center_dist, 0, 22.5])
                    cylinder(d = magnet_dia, h = 2.5);
            }
        color([0.82, 0.84, 0.88, 0.90])
            translate([-arm_center_dist, 0, 22.6])
                cylinder(d = magnet_dia - 0.2, h = 1.6);
    }
}

// ============================================================================
// Top-Level Dispatch
// ============================================================================
if (part == "sheet") {
    reference_sheet_3d();
} else if (part == "preview") {
    preview_hardware();
}
