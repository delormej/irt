# Inside Ride e-Motion Power & Resistance Model: Physics Audit and Proposed Revamp

> [!IMPORTANT]
> **Executive Summary:** The current firmware models magnetic power as a **cubic in servo position** that is **linear in speed** (with a negative y-intercept), and omits **rotational inertia** (acceleration/deceleration power). Analysis of the historical calibration data proves the magnet's physics is **separable** ($P_{\text{mag}}(x, v) = k_{\text{gap}} \cdot A(x) \cdot \frac{v^2}{v_{\text{pk}}^2 + v^2}$) to within **±2.3 W (<0.4%)** across the entire 35–560 W operating range. Replacing the current two-cubic + Cardano-root-solver implementation with this separable eddy-current model plus an inertial term ($P_{\text{accel}} = \frac{1}{2} M_{\text{eff}} \frac{v_k^2 - v_{k-1}^2}{\Delta t}$) is simultaneously **more accurate across all speeds**, **simpler to execute on the FPU-less nRF51**, and **trivially invertible for ERG mode**.

---

## Quick Reference: Model Constants

- **$K_{\text{drag}}$** *(N·s²/m²)*: Base aerodynamic/windage drag coefficient of the spinning rollers, wheels, and bearings with the magnet OFF (contributes $K_{\text{drag}} v^3$ watts).
- **$F_{\text{rr}}$** *(N)*: Constant rolling-resistance force from tire deformation on the drums and bearing friction with the magnet OFF (contributes $F_{\text{rr}} v$ watts).
- **$M_{\text{eff}}$** *(kg)*: Effective rotational mass of the flywheel (amplified by the 2.25× belt ratio), 3 drums, and bike wheels referred to road speed — determines how many watts go into accelerating/decelerating the rollers ($\frac{1}{2} M_{\text{eff}} \frac{\Delta(v^2)}{\Delta t}$).
- **$v_{\text{pk}}$** *(m/s)*: Characteristic drum speed where eddy-current braking **force** peaks (~7.5 m/s / 17 mph from initial coastdown data) — below $v_{\text{pk}}$ magnetic power rises like $v^2$; above $v_{\text{pk}}$ inductive reaction makes it roll over.
- **$A(x)$** *(1D LUT in watts)*: A 17-entry lookup table mapping servo position `x` (`800`–`1600`) to how strongly the magnet engages the drum (the asymptotic high-speed magnetic watts at that position, strictly decreasing to `0` at `1600`).
- **$k_{\text{gap}}$** *(unitless multiplier)*: Multiplicative air-gap calibration factor (default `1.0`) accounting for magnet-to-drum spacing tolerance ($F \propto B^2$).
- **$C_{\text{drum}}$** *(J/°C)*: Thermal mass (heat capacity) of the aluminum drum — controls how quickly the drum heats up for a given wattage dumped into it by eddy currents.
- **$h$** *(W/°C, or $h_0 + h_1 v$)*: Convective cooling rate of the drum to room air — controls how fast the drum sheds heat (and how much faster it cools when spinning faster).

---

## 1. Audit of Historical Data & Current Firmware Implementation

### 1.1 Historical Calibration Artifacts
No `.xlsx` / `.xls` spreadsheets exist in the repository or git history, but the complete historical datasets and model iterations are preserved in code and CSVs:

| Artifact | Representation | Units & Scope |
|---|---|---|
| [power.py](file:///home/delormej/dev/inside-ride/irt/python/power.py#L22-L23) | Discrete 9-level `slope` & `intercept` dicts | Speed in mph; legacy e-Motion levels 1–9 |
| [position_slope_intercept.csv](file:///home/delormej/dev/inside-ride/irt/python/magnet/position_slope_intercept.csv) | 19 servo positions (`800`–`1500`) $\rightarrow$ `(slope, intercept)` | $P_{\text{mag}}(v) = m \cdot v + b$, $v$ in m/s |
| [position_force.csv](file:///home/delormej/dev/inside-ride/irt/python/magnet/position_force.csv) | 16 servo positions (`800`–`1500`) $\rightarrow$ `(a, b)` | $F(v) = a/v + b \iff P(v) = b\cdot v + a$ (identical to linear power) |
| [find_force.py](file:///home/delormej/dev/inside-ride/irt/python/estimator/find_force.py#L71-L75) & [fit.py](file:///home/delormej/dev/inside-ride/irt/python/magnet/fit.py#L79) | Experimental Smythe eddy-current fit | $F(v) = F_0 \frac{v_{\text{pk}} v}{v_{\text{pk}}^2 + v^2}$ (prototyped in 2014–2015, never shipped to firmware) |

### 1.2 How the Firmware Currently Computes Power
In [power.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/power.c#L122-L146) and [magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c):

1. **Base (no-magnet) power** ([power.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/power.c#L83-L117)):
   $$P_{\text{base}}(v) = \bigl(K_{\text{drag}}\, v^2 + F_{\text{rr}}\bigr)\, v$$
   *(Falls back to a legacy linear mph/weight formula if `ca_drag` / `ca_rr` are `NaN`.)*
2. **Magnetic power** ([magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c#L46-L54), [L228-L280](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c#L228-L280)):
   - Evaluates the linear `(slope, intercept)` table at two anchor speeds: $v_1 = 6.705\text{ m/s}$ (15 mph) and $v_2 = 11.176\text{ m/s}$ (25 mph).
   - Fits a **3rd-order polynomial in servo position $x$** at each anchor speed (`low_factors[4]`, `high_factors[4]`).
   - At runtime, linearly interpolates the 4 cubic coefficients by speed:
     $$P_{\text{mag}}(x, v) = P_1(x) + \frac{v - v_1}{v_2 - v_1}\bigl(P_2(x) - P_1(x)\bigr)$$
     Because linear interpolation of polynomial coefficients is still linear in $v$, the firmware's speed law remains strictly `slope(x) * v + intercept(x)`.
3. **ERG-mode inverse (`magnet_position`)** ([magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c#L82-L132)):
   - Runs a Cardano trigonometric cubic root solver (`pow`, `j_acosf`, `j_cosf`, `j_sinf`, `j_sqrtf`) to invert the interpolated cubic on a Cortex-M0 without a hardware FPU.
4. **Total power**:
   $$P_{\text{total}} = P_{\text{base}}(v) + P_{\text{mag}}(x, v)$$
   *(No acceleration / rotational inertia term.)*

---

## 2. Physics Analysis: Where the Current Model Succeeds and Fails

### 2.1 Eddy-Current Braking vs. Speed ($v$)

When a permanent magnet with flux density $B$ sits over a spinning conducting (aluminum) drum of conductivity $\sigma$:

1. **Low-speed (Ohmic / resistive) regime ($v \ll v_{\text{pk}}$):**
   - Faraday's law: induced EMF $\mathcal{E} \propto Bv$.
   - Eddy current: $I = \mathcal{E}/R \propto \sigma Bv$.
   - Lorentz braking force: $F \propto I B \propto \sigma B^2 v$ (viscous damping).
   - Dissipated power: $P = Fv \propto \sigma B^2 v^2$ (**quadratic**, strictly $P(0) = 0$ and $P'(0) = 0$).

2. **High-speed (Inductive / armature-reaction) regime ($v \gtrsim v_{\text{pk}}$):**
   - The eddy currents generate an opposing magnetic field (loop self-inductance $L$ and skin depth $\delta \propto v^{-1/2}$).
   - Effective impedance grows as $Z = \sqrt{R^2 + (\omega L)^2}$, yielding the classic **Smythe / Wouterse eddy-current brake law**:
     $$F(v) = 2 F_{\max}\, \frac{v_{\text{pk}}\, v}{v_{\text{pk}}^2 + v^2} \quad\Longrightarrow\quad P(v) = F(v)\cdot v = A \cdot \frac{v^2}{v_{\text{pk}}^2 + v^2}$$
     where $A = 2 F_{\max} v_{\text{pk}}$ is the asymptotic high-speed power (in watts) and $v_{\text{pk}}$ is the characteristic velocity at which braking force peaks.

> [!NOTE]
> **Why `slope * v + intercept` with a *negative* intercept fit empirical data so well:**
> The S-curve $g(u) = \frac{u^2}{1+u^2}$ ($u = v / v_{\text{pk}}$) transitions from concave-up ($v^2$) to concave-down (saturation) through an **inflection point** at $u = 1/\sqrt{3} \approx 0.577$, where curvature $g''(u) = 0$.
>
> For $v_{\text{pk}} \approx 10\text{–}12\text{ m/s}$ (22–27 mph), the inflection point lands right in the middle of indoor cycling speeds (~13–16 mph). A straight-line fit over 10–25 mph achieves **$R^2 = 0.997\text{–}0.9996$** — and because the curve starts flat at $(0,0)$, that secant line **must** have a negative y-intercept (x-intercept $\approx 1.2\text{–}2.1\text{ m/s}$).

**Where the linear-in-speed model breaks down:**
- **Low speeds (< ~7–9 mph):** Predicts negative watts below ~2.7 mph and underpredicts power up to ~8 mph. This forced the hard cliff in [magnet.h](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.h#L41-L42) and [magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c#L238-L242) (`if (speed_mps < 7.1 mph) return 0.0f;`).
- **High speeds (> ~25–30 mph / sprints):** Extrapolates linearly forever instead of rolling over once $v > v_{\text{pk}}$, **overpredicting** sprint power.

---

### 2.2 Empirical Proof of Separability in the Existing Data

Because the small round magnet swings on an armature across the spinning drum surface, moving the servo changes the effective magnetic flux coupling $A(x)$ while leaving the drum's electromagnetic time constant ($v_{\text{pk}}$) essentially unchanged.

Testing this against [position_slope_intercept.csv](file:///home/delormej/dev/inside-ride/irt/python/magnet/position_slope_intercept.csv) confirms separability directly:

| Servo Pos | `-int / slope` (m/s) | $P(15\text{ mph})$ | $P(25\text{ mph})$ | Ratio $P(25)/P(15)$ | Fitted $A(x)$ (W) | Residual @ 15 mph | Residual @ 25 mph |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 800 | 1.27 | 308.6 W | 562.5 W | **1.82** | 1026.9 | +1.23 W | -2.23 W |
| 850 | 1.09 | 285.0 W | 512.2 W | **1.80** | 941.8 | -0.88 W | +1.60 W |
| 900 | 1.10 | 260.0 W | 467.2 W | **1.80** | 859.0 | -0.80 W | +1.44 W |
| 950 | 1.07 | 233.2 W | 418.3 W | **1.79** | 769.9 | -0.95 W | +1.72 W |
| 1000 | 1.22 | 203.3 W | 369.1 W | **1.82** | 675.2 | +0.40 W | -0.72 W |
| 1050 | 1.28 | 175.1 W | 319.3 W | **1.82** | 582.8 | +0.76 W | -1.38 W |
| 1100 | 1.04 | 142.3 W | 254.6 W | **1.79** | 469.2 | -0.77 W | +1.39 W |
| 1150 | 1.21 | 108.8 W | 197.4 W | **1.81** | 361.3 | +0.17 W | -0.31 W |
| 1200 | 1.21 | 79.1 W | 143.4 W | **1.81** | 262.4 | +0.13 W | -0.23 W |
| 1250 | 1.24 | 55.4 W | 100.9 W | **1.82** | 184.3 | +0.16 W | -0.30 W |
| 1300 | 1.09 | 34.6 W | 62.2 W | **1.80** | 114.4 | -0.11 W | +0.20 W |
| 1400 | 3.02* | 11.6 W | 25.8 W | 2.21* | 42.9 | +1.31 W | -2.36 W |
| 1500 | 3.74* | 4.9 W | 12.4 W | 2.51* | 19.5 | +0.95 W | -1.72 W |

*\*Below ~30 W (`1325`–`1500`), ratio noise increases only because tiny residuals (3–12 W) are being divided after subtracting the no-magnet curve.*

Across the entire primary operating range (`800`–`1300`, 35–562 W):
- $P(25\text{ mph}) / P(15\text{ mph}) = \mathbf{1.80 \pm 0.015}$.
- Solving $\frac{f(11.176)}{f(6.705)} = 1.81$ yields a single drum constant **$v_{\text{pk}} = 10.2\text{ m/s}$ (~22.9 mph)**.
- A single 1D position curve $A(x)$ reproduces the entire 2D surface to within **±1.3 W at 15 mph** and **±2.3 W at 25 mph** (<0.4% error).

---

### 2.3 Position Curve Artifacts & Existing Firmware Bugs

1. **Cubic polynomial turn-up (`root_position` hack):** As the round magnet swings off the drum (`1450`–`1600`), real flux engagement decays asymptotically to `0`. A 3rd-order polynomial cannot stay flat near zero and bends back upward — forcing `root_position = 1454` and the piecewise `watts_linear()` / `position_linear()` patches in [magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c#L60-L76).
2. **Air-gap offset bug in `watts_offset()`:**
   > [!WARNING]
   > In [magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c#L159-L172), `watts_offset()` has two defects:
   > 1. **Wrong physics (additive instead of multiplicative):** Air-gap variation scales $B$ and therefore $F \propto B^2$ by a **percentage multiplier** (correctly computed as `force / estForce` in [MagGapCalibration.cs](file:///home/delormej/dev/inside-ride/irt/calibration/MagGapCalibration.cs#L46)), yet `magnet.c` *adds* `GAP_OFFSET` to force (`adjusted_force = force + offset`), biasing low-resistance positions disproportionately.
   > 2. **Unused `invert` flag:** `magnet_position()` passes `invert = true` to `watts_offset()`, but the function only logs `invert` and applies `+ offset` in both directions.
3. **Thermal drift (unmodeled):** Aluminum conductivity $\sigma(T)$ drops ~0.4%/°C. A 50°C drum temperature rise reduces $\sigma$ by ~17%, lowering low-speed resistance ($F \propto \sigma$) and shifting $v_{\text{pk}} \propto 1/\sigma$ upward.

---

### 2.4 Missing Physics: Acceleration & Deceleration (Rotational Inertia)

Currently, [power.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/power.c#L122-L135) computes steady-state power only:
$$P_{\text{reported}} = P_{\text{base}}(v) + P_{\text{mag}}(x, v)$$

On rollers, the bike and rider have zero translational velocity, so all stored kinetic energy is **rotational** — distributed across the **flywheel**, the **3 aluminum roller drums**, and the **2 bicycle wheels**:

$$E_k = \frac{1}{2} I_{\text{eq}}\, \omega_{\text{drum}}^2 = \frac{1}{2} M_{\text{eff}}\, v^2$$

From [speed.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/speed.c#L33-L48), the flywheel is belt-geared to the drum at **2.25×** (`22.5 cm / 10 cm`). Because kinetic energy scales with $\omega^2$, the flywheel's effective inertia referred to the drum is amplified by $2.25^2 \approx \mathbf{5.06\times}$!

The instantaneous power required to accelerate (or recovered while decelerating) that rotating mass is:

$$P_{\text{accel}} = \frac{dE_k}{dt} = M_{\text{eff}}\, v\, \frac{dv}{dt}$$

**Why omitting $P_{\text{accel}}$ is a major error:**
Assuming a representative effective rotational mass $M_{\text{eff}} \approx 15\text{ kg}$ (flywheel $\times 5.06$ + 3 drums + 2 bike wheels):
- **Sprint jump (15 $\rightarrow$ 25 mph in 4 s, $\dot{v} \approx +1.1\text{ m/s}^2$, $v \approx 9\text{ m/s}$):**
  $$P_{\text{accel}} \approx 15 \times 9 \times 1.1 \approx \mathbf{+150\text{ W}}$$
  The current firmware **underreports** sprint surges by ~100–200 W.
- **Coasting / stopping pedaling (25 mph, $\dot{v} \approx -1.0\text{ m/s}^2$):**
  $$P_{\text{accel}} \approx \mathbf{-135\text{ W}}$$
  The current firmware **continues reporting 200–500 W** while the rider isn't pedaling at all, decaying only as the rollers spin down!
- **Freewheel constraint:** A bicycle freewheel cannot transfer negative torque from the rollers back into the rider's legs, so total reported rider power must be clamped at zero:
  $$P_{\text{rider}} = \max\!\Bigl(0,\; P_{\text{base}}(v) + P_{\text{mag}}(x, v) + P_{\text{accel}}\Bigr)$$

> [!TIP]
> **Free calibration bonus:** During a coastdown ($P_{\text{rider}} = 0$), energy conservation gives:
> $$-M_{\text{eff}}\, v\, \frac{dv}{dt} = P_{\text{base}}(v) + P_{\text{mag}}(x, v)$$
> That means $M_{\text{eff}}$ can be measured directly on any e-Motion unit with a single coastdown test against a known power curve (or by measuring the flywheel + drum geometry once, since all e-Motion hardware shares the same drums and flywheel — only bike wheel inertia varies slightly by ~0.5–1.0 kg).

---

## 3. Proposed Revamped Model

### 3.1 Complete Equations

$$\begin{aligned}
P_{\text{base}}(v) &= \bigl(K_{\text{drag}}\, v^2 + F_{\text{rr}}\bigr)\, v \\[6pt]
P_{\text{mag}}(x, v) &= k_{\text{gap}} \cdot A(x) \cdot \frac{v^2}{v_{\text{pk}}^2 + v^2} \\[6pt]
P_{\text{accel}}(v_k, v_{k-1}, \Delta t) &= \frac{1}{2}\, M_{\text{eff}}\, \frac{v_k^2 - v_{k-1}^2}{\Delta t} \\[6pt]
P_{\text{total}} &= \max\!\Bigl(0,\; P_{\text{base}}(v_k) + P_{\text{mag}}(x, v_k) + P_{\text{accel}}\Bigr)
\end{aligned}$$

**Why the discrete energy form $\frac{1}{2} M_{\text{eff}} \frac{v_k^2 - v_{k-1}^2}{\Delta t}$ is ideal for firmware:**
1. Algebraically equals $M_{\text{eff}} \cdot \bar{v} \cdot \frac{\Delta v}{\Delta t}$ (exact average inertial power across the sample interval).
2. Telescopes to **exact kinetic energy conservation** over any sprint + coastdown cycle (zero drift).
3. Uses the exact `1/2048 s` tick timestamps already stored in `m_speed_fifo` in [speed.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/speed.c#L50-L52).

### 3.2 Architecture & ERG-Mode Inversion Flow

```mermaid
flowchart LR
    subgraph Inputs
        V["Speed v_k, v_k-1, dt\n(from speed_event_fifo)"]
        X["Servo Position x"]
        T["Target Watts P_target\n(ERG / Sim Mode)"]
    end

    subgraph Forward["Forward Power (power_calc)"]
        PB["P_base = (K*v^2 + rr)*v"]
        PM["P_mag = k_gap * LUT_A(x) * v^2/(v_pk^2 + v^2)"]
        PA["P_accel = 0.5 * M_eff * (v_k^2 - v_k-1^2) / dt"]
        SUM["P_total = max(0, P_base + P_mag + P_accel)"]
    end

    subgraph Inverse["ERG Mode Inverse (magnet_position)"]
        NEED["P_mag_req = P_target - P_base(v)"]
        AT["A_target = P_mag_req / (k_gap * f(v))"]
        INV["x = LUT_A_inverse(A_target)\n(monotonic binary search + lerp)"]
    end

    V --> PB --> SUM
    V --> PM --> SUM
    X --> PM
    V --> PA --> SUM

    T --> NEED --> AT --> INV
    V --> NEED
    V --> AT
```

> [!NOTE]
> Notice that **ERG-mode inversion (`magnet_position`) uses steady-state $P_{\text{target}} - P_{\text{base}}(v)$** — you do **not** subtract $P_{\text{accel}}$ inside the servo feedback loop, or else accelerating would cause the servo to back off and oscillate.

### 3.3 Comparison: Current vs. Proposed Model

| Dimension | Current Firmware | Proposed Model |
|---|---|---|
| **Speed law** | Linear with negative intercept (`7.1 mph` cliff) | Smythe eddy-current $\frac{v^2}{v_{\text{pk}}^2 + v^2}$ (valid from $0$ to $40+$ mph) |
| **Position law** | Two 4-coeff cubics + `root_position` + linear tail | Single monotonic 1D LUT `A[17]` (50-unit steps, `800`–`1600`, strictly decreasing to `0`) |
| **ERG inversion** | Cardano cubic root solver (`pow`, `acos`, `cos`, `sin`, `sqrt`) | 1 division + 4-step binary search + linear interp (~10× faster on Cortex-M0) |
| **Gap calibration** | Additive force offset (wrong physics + `invert` bug) | Multiplicative `k_gap` (`* k_gap` forward, `/ k_gap` inverse) |
| **Accel / Decel** | Ignored (ghost watts when coasting; lag on sprints) | Exact discrete $\Delta E_k / \Delta t$ with freewheel `>= 0` clamp |
| **Stored params** | 8 floats + 2 speeds + `root_position` + `gap_offset` | 1 `v_pk` + 1 `M_eff` + 1 `k_gap` + 17-entry `uint16_t` LUT (34 bytes!) |

---

## 4. Concrete nRF51 C Reference Implementation

The entire magnet model collapses from ~330 lines in [magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c) to ~75 lines with **zero transcendental math calls**:

```c
// Monotonic 1D LUT of asymptotic high-speed magnet power A(x) in watts,
// indexed every 50 servo units from pos=800 (idx 0) to pos=1600 (idx 16).
// Seeded from position_slope_intercept.csv with v_pk = 10.2 m/s.
#define MAG_POS_MIN       800u
#define MAG_POS_MAX       1600u
#define MAG_POS_STEP      50u
#define MAG_LUT_LEN       17u

static const uint16_t m_lut_a[MAG_LUT_LEN] = {
    1027, 942, 859, 770, 675, 583, 469, 361,
     262, 184, 114,  73,  43,  28,  16,   7,   0
};

static inline float eddy_speed_factor(float v, float v_pk)
{
    if (v <= 0.0f) return 0.0f;
    float v2 = v * v;
    return v2 / (v_pk * v_pk + v2);
}

static float lut_a_forward(uint16_t pos)
{
    if (pos <= MAG_POS_MIN) return (float)m_lut_a[0];
    if (pos >= MAG_POS_MAX) return 0.0f;

    uint16_t offset = pos - MAG_POS_MIN;
    uint8_t  idx    = offset / MAG_POS_STEP;
    float    frac   = (float)(offset % MAG_POS_STEP) / (float)MAG_POS_STEP;

    return m_lut_a[idx] + frac * ((float)m_lut_a[idx + 1] - (float)m_lut_a[idx]);
}

static uint16_t lut_a_inverse(float a_target)
{
    if (a_target <= 0.0f)          return MAG_POS_MAX;
    if (a_target >= m_lut_a[0])    return MAG_POS_MIN;

    // Linear or binary search over strictly decreasing m_lut_a[]
    for (uint8_t i = 0; i < MAG_LUT_LEN - 1; i++)
    {
        if (a_target <= m_lut_a[i] && a_target >= m_lut_a[i + 1])
        {
            float span = (float)(m_lut_a[i] - m_lut_a[i + 1]);
            float frac = (span > 0.0f) ? ((float)m_lut_a[i] - a_target) / span : 0.0f;
            return MAG_POS_MIN + (i * MAG_POS_STEP) + (uint16_t)(frac * MAG_POS_STEP + 0.5f);
        }
    }
    return MAG_POS_MAX;
}

float magnet_watts_v2(float speed_mps, uint16_t position, float v_pk, float k_gap)
{
    return k_gap * lut_a_forward(position) * eddy_speed_factor(speed_mps, v_pk);
}

uint16_t magnet_position_v2(float speed_mps, float mag_watts, float v_pk, float k_gap,
                            target_power_e *p_target)
{
    if (mag_watts <= 0.0f)
    {
        *p_target = (mag_watts < 0.0f) ? TARGET_SPEED_TOO_HIGH : TARGET_AT_POWER;
        return MAG_POS_MAX;
    }

    float denom = k_gap * eddy_speed_factor(speed_mps, v_pk);
    if (denom <= 1e-4f)
    {
        *p_target = TARGET_SPEED_TOO_LOW;
        return MAG_POS_MIN;
    }

    float a_target = mag_watts / denom;
    if (a_target > (float)m_lut_a[0])
    {
        *p_target = TARGET_SPEED_TOO_LOW;
        return MAG_POS_MIN;
    }

    *p_target = TARGET_AT_POWER;
    return lut_a_inverse(a_target);
}
```

### Inertial Power Addition in `power.c`

To avoid amplifying single-tick optical jitter when differentiating speed, compute $P_{\text{accel}}$ over a **0.5–1.0 s window** (using `speed_event_fifo` or a light EMA filter on `v`, e.g., $\alpha = 0.4$ at 2 Hz):

```c
static float m_prev_speed_mps = 0.0f;

float power_accel(float speed_mps, float dt_sec, float m_eff_kg)
{
    float p_accel = 0.0f;
    if (dt_sec > 0.05f && dt_sec < 2.0f)
    {
        // Exact average inertial power: d(0.5 * M_eff * v^2) / dt
        p_accel = 0.5f * m_eff_kg * (speed_mps * speed_mps - m_prev_speed_mps * m_prev_speed_mps) / dt_sec;
    }
    m_prev_speed_mps = speed_mps;
    return p_accel;
}

// Inside power_calc():
float total = magoff_power + mag_watts + power_accel(v_filt, dt_sec, M_EFF_KG);
p_meas->instant_power = (total > 0.0f) ? (int16_t)(total + 0.5f) : 0;
```

---

## 5. Recommended Empirical Validation Protocol

Before shipping to firmware, three short rides with a reference power meter (crank/pedal) will lock down all constants:

1. **Speed-Sweep Test (validates $v_{\text{pk}}$ and high-speed rollover):**
   - Lock servo at 3 fixed positions (`900`, `1100`, `1300`).
   - Hold steady-state speed for 20 s each at **6, 10, 15, 20, 25, 30, and 35 mph**.
   - Subtract $P_{\text{base}}(v)$ and fit $P_{\text{mag}}(v) = A \cdot \frac{v^2}{v_{\text{pk}}^2 + v^2}$.
   - *Check:* If 30–35 mph data sits slightly *above* the pure Smythe curve (thick-drum skin effect), test a single exponent $\alpha \in [0.7, 1.0]$ in $\frac{v^2}{(v_{\text{pk}}^2 + v^2)^\alpha}$.
2. **Coastdown Test (measures $M_{\text{eff}}$ directly):**
   - Spin up to 25 mph with magnet OFF (`2000`), stop pedaling completely, log `speed_mps(t)` down to 5 mph.
   - Repeat with magnet at `1100`.
   - Fit $M_{\text{eff}} = \frac{P_{\text{base}}(v) + P_{\text{mag}}(x, v)}{-v \cdot dv/dt}$ across the curve — both runs should yield the same $M_{\text{eff}}$ (expected ~12–20 kg).
3. **Sprint & Stop-Pedaling Test (validates filtering & feel):**
   - Perform 5 s sprint surges and abrupt coastdowns while logging reference power vs. modeled `P_total`.
   - Tune the velocity smoothing window (`0.5 s` vs `1.0 s`) so `P_total` tracks sprint peaks without excessive jitter at steady cadence, and drops cleanly to `0 W` within ~1 s of stopping pedaling.
4. **Optional Thermal Check (20-minute sweet-spot hold):**
   - Hold steady 20 mph at position `1050` for 20 minutes and log reference power vs. time to quantify drum heat-soak drift (~% drop over 20 min) and decide if a simple thermal compensation factor is worth adding later.
