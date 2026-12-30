"""
Procedural 3D vehicle generator for Sky Mega Ramp 3D (Blender 4.0+ bpy / bmesh).

Generates two game-ready GLB assets in Three.js standard right-handed coordinates:
  +Y up, +Z forward, +X left, bottom of tires flush at Y = 0.0.

Outputs:
  1. public/models/supra_a80.glb    (~14k-17k tris, glossy black A80 Supra-inspired coupe)
  2. public/models/traffic_car.glb  (~2.0k-2.6k tris, lightweight tintable NPC coupe)

Also renders a 2-angle Cycles preview image of supra_a80.glb (Rear 3/4 + Front 3/4)
and prints a full GLB binary verification report.

Run:
  blender --background --python scripts/build_cars.py
"""

import json
import math
import os
import struct

import bpy
import bmesh
from mathutils import Matrix, Vector


PROJECT_ROOT = "/home/antigravity/sky-mega-ramp-3d"
MODELS_DIR = os.path.join(PROJECT_ROOT, "public", "models")
SUPRA_GLB = os.path.join(MODELS_DIR, "supra_a80.glb")
TRAFFIC_GLB = os.path.join(MODELS_DIR, "traffic_car.glb")
PREVIEW_DIR = "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/adcbead7-3024-4e70-95ab-716b64f65b5e/scratch"
PREVIEW_PNG = os.path.join(PREVIEW_DIR, "car_preview.png")


# =============================================================================
# Coordinate Conversion:
#   Three.js (+X left, +Y up, +Z forward) <-> Blender (+X, -Z, +Y)
# When Blender exports glTF with export_yup=True:
#   Blender (bx, by, bz) -> glTF (bx, bz, -by)
# Therefore Blender (x, -z_fwd, y_up) exports as exact glTF (x, y_up, z_fwd).
# =============================================================================
def pt(x: float, y_up: float, z_fwd: float) -> Vector:
    return Vector((x, -z_fwd, y_up))


def bl_to_3js(v: Vector) -> Vector:
    return Vector((v.x, v.z, -v.y))


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def make_material(
    name: str,
    base_color=(0.5, 0.5, 0.5, 1.0),
    metallic=0.0,
    roughness=0.5,
    coat_weight=0.0,
    coat_roughness=0.05,
    emission_color=None,
    emission_strength=0.0,
    alpha=1.0,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")

    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness

    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat_weight
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    elif "Clearcoat" in bsdf.inputs:
        bsdf.inputs["Clearcoat"].default_value = coat_weight
        bsdf.inputs["Clearcoat Roughness"].default_value = coat_roughness

    if emission_color is not None and emission_strength > 0.0:
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = emission_color
            bsdf.inputs["Emission Strength"].default_value = emission_strength
        elif "Emission" in bsdf.inputs:
            bsdf.inputs["Emission"].default_value = emission_color
            bsdf.inputs["Emission Strength"].default_value = emission_strength

    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"

    return mat


def set_smooth(mesh, smooth=True):
    if len(mesh.polygons) > 0:
        mesh.polygons.foreach_set("use_smooth", [smooth] * len(mesh.polygons))
    mesh.update()


def link_object(obj, collection=None):
    if collection is None:
        collection = bpy.context.scene.collection
    if obj.name not in collection.objects:
        collection.objects.link(obj)
    return obj


def apply_modifiers(obj):
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    for mod in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=mod.name)
    obj.select_set(False)


def create_mesh_obj(name: str, bm: bmesh.types.BMesh, mat=None, smooth=True):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh, smooth)
    obj = bpy.data.objects.new(name, mesh)
    link_object(obj)
    if mat is not None:
        obj.data.materials.append(mat)
    return obj


def sample_surface(obj, origin_3js, dir_3js):
    """Raycast against obj in Three.js coordinates; returns (hit_3js, normal_3js) or fallback."""
    orig_bl = pt(*origin_3js)
    dir_bl = pt(*dir_3js).normalized()
    hit, loc, norm, _ = obj.ray_cast(orig_bl, dir_bl)
    if hit:
        return bl_to_3js(loc), bl_to_3js(norm).normalized()
    ok, loc, norm, _ = obj.closest_point_on_mesh(orig_bl)
    if ok:
        return bl_to_3js(loc), bl_to_3js(norm).normalized()
    return Vector(origin_3js), -Vector(dir_3js).normalized()


def add_box_bmesh(bm, cx, cy, cz, sx, sy, sz, rot_x=0.0, rot_y=0.0, rot_z=0.0, mat_idx=0):
    """Add a box specified in Three.js coords (center cx,cy,cz; full sizes sx,sy,sz)."""
    mat = (
        Matrix.Translation(pt(cx, cy, cz))
        @ Matrix.Rotation(rot_y, 4, "Z")   # yaw around Three.js Y -> Blender Z
        @ Matrix.Rotation(-rot_z, 4, "Y")  # roll around Three.js Z -> Blender -Y
        @ Matrix.Rotation(rot_x, 4, "X")   # pitch around Three.js X -> Blender X
        @ Matrix.Diagonal((sx, sz, sy, 1.0))
    )
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    vert_set = set(ret["verts"])
    for f in bm.faces:
        if all(v in vert_set for v in f.verts):
            f.material_index = mat_idx
            f.smooth = False
    return ret["verts"]


def add_cylinder_along_z(
    bm, cx, cy, z0, z1, r0, r1=None, segs=14, cap_ends=True, mat_idx=0, smooth=True
):
    if r1 is None:
        r1 = r0
    ring0, ring1 = [], []
    for i in range(segs):
        a = 2.0 * math.pi * i / segs
        ca, sa = math.cos(a), math.sin(a)
        ring0.append(bm.verts.new(pt(cx + r0 * ca, cy + r0 * sa, z0)))
        ring1.append(bm.verts.new(pt(cx + r1 * ca, cy + r1 * sa, z1)))
    for i in range(segs):
        ni = (i + 1) % segs
        f = bm.faces.new((ring0[i], ring0[ni], ring1[ni], ring1[i]))
        f.material_index = mat_idx
        f.smooth = smooth
    if cap_ends:
        f0 = bm.faces.new(list(reversed(ring0)))
        f0.material_index = mat_idx
        f0.smooth = False
        f1 = bm.faces.new(ring1)
        f1.material_index = mat_idx
        f1.smooth = False


def add_tube_along_z(bm, cx, cy, z0, z1, r_outer, r_inner, segs=16, mat_outer=0, mat_inner=1):
    """Hollow thick-walled exhaust tip along Three.js Z."""
    o0, o1, i0, i1 = [], [], [], []
    for k in range(segs):
        a = 2.0 * math.pi * k / segs
        ca, sa = math.cos(a), math.sin(a)
        o0.append(bm.verts.new(pt(cx + r_outer * ca, cy + r_outer * sa, z0)))
        o1.append(bm.verts.new(pt(cx + r_outer * ca, cy + r_outer * sa, z1)))
        i0.append(bm.verts.new(pt(cx + r_inner * ca, cy + r_inner * sa, z0)))
        i1.append(bm.verts.new(pt(cx + r_inner * ca, cy + r_inner * sa, z1)))
    for k in range(segs):
        nk = (k + 1) % segs
        for quad, m in (
            ((o0[k], o0[nk], o1[nk], o1[k]), mat_outer),
            ((o1[k], o1[nk], i1[nk], i1[k]), mat_outer),
            ((i1[k], i1[nk], i0[nk], i0[k]), mat_inner),
        ):
            f = bm.faces.new(quad)
            f.material_index = m
            f.smooth = True
    f_cap = bm.faces.new(i0)
    f_cap.material_index = mat_inner
    f_cap.smooth = False


def make_basis_from_normal(normal_3js: Vector):
    """Return orthonormal basis (u, v, n) in Three.js space where n is the outward normal."""
    n = normal_3js.normalized()
    up_ref = Vector((0.0, 1.0, 0.0))
    if abs(n.dot(up_ref)) > 0.92:
        up_ref = Vector((0.0, 0.0, 1.0))
    u = up_ref.cross(n).normalized()
    v = n.cross(u).normalized()
    return u, v, n


def add_oriented_torus(
    bm, center_3js: Vector, normal_3js: Vector, major_r, minor_r,
    major_segs=14, minor_segs=6, mat_idx=0
):
    """Add a smooth torus centered at center_3js, lying in the plane perpendicular to normal_3js."""
    u, v, n = make_basis_from_normal(normal_3js)
    rings = []
    for i in range(major_segs):
        a = 2.0 * math.pi * i / major_segs
        ca, sa = math.cos(a), math.sin(a)
        radial = u * ca + v * sa
        ring = []
        for j in range(minor_segs):
            b = 2.0 * math.pi * j / minor_segs
            cb, sb = math.cos(b), math.sin(b)
            pos = center_3js + radial * (major_r + minor_r * cb) + n * (minor_r * sb)
            ring.append(bm.verts.new(pt(pos.x, pos.y, pos.z)))
        rings.append(ring)
    for i in range(major_segs):
        ni = (i + 1) % major_segs
        for j in range(minor_segs):
            nj = (j + 1) % minor_segs
            f = bm.faces.new((rings[i][j], rings[ni][j], rings[ni][nj], rings[i][nj]))
            f.material_index = mat_idx
            f.smooth = True


def add_oriented_dome_disc(
    bm, center_3js: Vector, normal_3js: Vector, radius, dome=0.010, segs=14, mat_idx=0
):
    """Add a slightly domed circular lens disc facing along normal_3js."""
    u, v, n = make_basis_from_normal(normal_3js)
    tip = center_3js + n * dome
    c_vert = bm.verts.new(pt(tip.x, tip.y, tip.z))
    ring = []
    for i in range(segs):
        a = 2.0 * math.pi * i / segs
        pos = center_3js + (u * math.cos(a) + v * math.sin(a)) * radius
        ring.append(bm.verts.new(pt(pos.x, pos.y, pos.z)))
    for i in range(segs):
        ni = (i + 1) % segs
        f = bm.faces.new((c_vert, ring[i], ring[ni]))
        f.material_index = mat_idx
        f.smooth = True


def add_pillar_beam(bm, p_a, p_b, width=0.032, depth=0.042, mat_idx=0):
    va, vb = Vector(p_a), Vector(p_b)
    d = vb - va
    if d.length < 1e-4:
        return
    dn = d.normalized()
    up_ref = Vector((0.0, 1.0, 0.0)) if abs(dn.y) < 0.92 else Vector((0.0, 0.0, 1.0))
    side = dn.cross(up_ref).normalized()
    norm = side.cross(dn).normalized()
    hw, hd = width * 0.5, depth * 0.5
    corners = [(-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd)]
    r0, r1 = [], []
    for cw, cd in corners:
        off = side * cw + norm * cd
        pa, pb = va + off, vb + off
        r0.append(bm.verts.new(pt(pa.x, pa.y, pa.z)))
        r1.append(bm.verts.new(pt(pb.x, pb.y, pb.z)))
    for k in range(4):
        nk = (k + 1) % 4
        f = bm.faces.new((r0[k], r0[nk], r1[nk], r1[k]))
        f.material_index = mat_idx
        f.smooth = True
    bm.faces.new(list(reversed(r0))).material_index = mat_idx
    bm.faces.new(r1).material_index = mat_idx


def loft_symmetric_shell(
    bm,
    stations,
    cap_front=True,
    cap_rear=True,
    mat_idx_fn=None,
    crease_edges_fn=None,
):
    """
    Loft a closed symmetric 3D shell from half cross-sections (x >= 0).
    Each station has even length N: index 0 is bottom center (x=0), index N-1 is top center (x=0).
    Pure-quad front and rear caps eliminate pinching under Catmull-Clark Subdivision.
    """
    n_pts = len(stations[0])
    rings = []
    for st in stations:
        assert len(st) == n_pts
        ring = []
        for k in range(n_pts):
            x, y, z = st[k]
            if k == 0 or k == n_pts - 1:
                x = 0.0
            ring.append(bm.verts.new(pt(x, y, z)))
        for k in range(n_pts - 2, 0, -1):
            x, y, z = st[k]
            ring.append(bm.verts.new(pt(-x, y, z)))
        rings.append(ring)

    ring_len = len(rings[0])

    for s in range(len(rings) - 1):
        r0, r1 = rings[s], rings[s + 1]
        for j in range(ring_len):
            nj = (j + 1) % ring_len
            f = bm.faces.new((r0[j], r0[nj], r1[nj], r1[j]))
            f.smooth = True
            if mat_idx_fn is not None:
                half_k = j if j < n_pts - 1 else (ring_len - 1 - j)
                f.material_index = mat_idx_fn(s, half_k)

    def m_idx(k):
        if k == 0:
            return 0
        if k == n_pts - 1:
            return n_pts - 1
        return ring_len - k

    def build_cap(ring, reverse=False, station_idx=0):
        half = n_pts // 2
        for k in range(half - 1):
            quad = (ring[k], ring[k + 1], ring[n_pts - 2 - k], ring[n_pts - 1 - k])
            if reverse:
                quad = tuple(reversed(quad))
            f = bm.faces.new(quad)
            f.smooth = True
            if mat_idx_fn is not None:
                f.material_index = mat_idx_fn(station_idx, half)
        for k in range(half - 1):
            a, b = m_idx(k), m_idx(k + 1)
            c, d = m_idx(n_pts - 2 - k), m_idx(n_pts - 1 - k)
            quad = (ring[d], ring[c], ring[b], ring[a])
            if reverse:
                quad = tuple(reversed(quad))
            f = bm.faces.new(quad)
            f.smooth = True
            if mat_idx_fn is not None:
                f.material_index = mat_idx_fn(station_idx, half)

    if cap_front:
        build_cap(rings[0], reverse=False, station_idx=0)
    if cap_rear:
        build_cap(rings[-1], reverse=True, station_idx=len(rings) - 2)

    if crease_edges_fn is not None:
        crease_layer = bm.edges.layers.float.get("crease_edge")
        if crease_layer is None:
            crease_layer = bm.edges.layers.float.new("crease_edge")
        crease_edges_fn(bm, rings, n_pts, ring_len, crease_layer)

    return rings


# =============================================================================
# 1. BUILD SUPRA A80 (Glossy Black 90s Japanese Sports Coupe)
# =============================================================================
def build_supra_a80():
    clear_scene()

    # --- Materials ---
    mat_body = make_material(
        "BodyPaint",
        base_color=(0.015, 0.015, 0.018, 1.0),
        metallic=0.35,
        roughness=0.08,
        coat_weight=1.0,
        coat_roughness=0.03,
    )
    mat_wing = make_material(
        "WingBlack",
        base_color=(0.02, 0.02, 0.025, 1.0),
        metallic=0.15,
        roughness=0.18,
        coat_weight=0.45,
        coat_roughness=0.10,
    )
    mat_glass = make_material(
        "GlassTint",
        base_color=(0.02, 0.03, 0.05, 1.0),
        metallic=0.15,
        roughness=0.04,
        coat_weight=1.0,
        coat_roughness=0.02,
    )
    mat_tail_smoked = make_material(
        "TailLightSmoked",
        base_color=(0.06, 0.01, 0.01, 1.0),
        metallic=0.10,
        roughness=0.08,
        coat_weight=0.85,
        coat_roughness=0.03,
    )
    mat_tail_glow = make_material(
        "TailLightGlow",
        base_color=(0.35, 0.02, 0.02, 1.0),
        metallic=0.0,
        roughness=0.10,
        coat_weight=0.65,
        coat_roughness=0.04,
        emission_color=(0.7, 0.03, 0.02, 1.0),
        emission_strength=1.2,
    )
    mat_headlight = make_material(
        "HeadLightLens",
        base_color=(0.78, 0.86, 0.96, 1.0),
        metallic=0.20,
        roughness=0.04,
        coat_weight=0.95,
        coat_roughness=0.02,
        emission_color=(0.88, 0.94, 1.0, 1.0),
        emission_strength=0.45,
    )
    mat_chrome = make_material(
        "ChromeMetal",
        base_color=(0.88, 0.90, 0.93, 1.0),
        metallic=1.0,
        roughness=0.12,
    )
    mat_alloy = make_material(
        "AlloyRim",
        base_color=(0.56, 0.58, 0.63, 1.0),
        metallic=0.90,
        roughness=0.22,
    )
    mat_tire = make_material(
        "TireRubber",
        base_color=(0.030, 0.030, 0.034, 1.0),
        metallic=0.0,
        roughness=0.78,
    )
    mat_caliper = make_material(
        "BrakeCaliperRed",
        base_color=(0.78, 0.035, 0.025, 1.0),
        metallic=0.25,
        roughness=0.26,
        coat_weight=0.5,
        coat_roughness=0.10,
    )
    mat_trim = make_material(
        "DarkTrim",
        base_color=(0.022, 0.023, 0.026, 1.0),
        metallic=0.06,
        roughness=0.52,
    )

    # Wheel layout constants (Three.js coords)
    WHEEL_R = 0.330
    WHEEL_Y = 0.330  # Exact Y = 0.000 at bottom of tire
    Z_FRONT = 1.34
    Z_REAR = -1.30
    X_WHEEL_F = 0.805
    X_WHEEL_R = 0.805
    W_TIRE_F = 0.250
    W_TIRE_R = 0.290

    # =========================================================================
    # A. MAIN SCULPTED LOWER BODY SHELL (Subsurf Level 2 -> ~8,320 tris)
    # =========================================================================
    def make_body_station(
        z_base, w_max, y_floor, y_rocker, x_tub,
        y_low, y_mid, y_sh, y_belt, y_top,
        w_belt_ratio=0.90, w_top_ratio=0.52,
        z_low_off=0.0, z_mid_off=0.0, z_top_off=0.0,
        in_arch=False, power_bulge=0.0,
    ):
        x_rocker = w_max * 0.96 if in_arch else w_max * 0.945
        x_low = w_max * 0.995
        x_mid = w_max
        x_sh = w_max * 0.965
        x_belt = w_max * w_belt_ratio
        x_mid_top = x_belt * w_top_ratio

        if in_arch:
            p0 = (0.0, y_floor, z_base + z_low_off)
            p1 = (x_tub, y_floor + 0.01, z_base + z_low_off)
            p2 = (x_tub, y_rocker - 0.015, z_base + z_low_off * 0.5)
            p3 = (x_rocker, y_rocker, z_base + z_low_off * 0.3)
        else:
            p0 = (0.0, y_floor, z_base + z_low_off)
            p1 = (x_tub, y_floor + 0.008, z_base + z_low_off)
            p2 = (x_rocker * 0.93, y_rocker - 0.02, z_base + z_low_off * 0.8)
            p3 = (x_rocker, y_rocker, z_base + z_low_off * 0.5)

        p4 = (x_low, y_low, z_base + z_mid_off * 0.8)
        p5 = (x_mid, y_mid, z_base + z_mid_off)
        p6 = (x_sh, y_sh, z_base + z_mid_off * 0.5 + z_top_off * 0.5)
        p7 = (x_belt, y_belt, z_base + z_top_off * 0.85)
        p8 = (x_mid_top, y_top - 0.010 + power_bulge * 0.35, z_base + z_top_off * 0.95)
        p9 = (0.0, y_top + power_bulge, z_base + z_top_off)
        return [p0, p1, p2, p3, p4, p5, p6, p7, p8, p9]

    def arch_y(z, z_c, r_a=0.40):
        dz = z - z_c
        if abs(dz) >= r_a:
            return 0.165
        return WHEEL_Y + math.sqrt(max(0.0, r_a * r_a - dz * dz))

    # 16 finely sculpted stations -> 15 spans -> 278 quads -> Subsurf L2 = 8,896 tris
    body_stations = [
        # 0: Front nose tip (curved overhanging upper bumper nose at +2.28, lower intake recessed to +2.20)
        make_body_station(
            z_base=2.23, w_max=0.64, y_floor=0.165, y_rocker=0.20, x_tub=0.46,
            y_low=0.31, y_mid=0.43, y_sh=0.51, y_belt=0.55, y_top=0.56,
            w_belt_ratio=0.83, w_top_ratio=0.50,
            z_low_off=-0.04, z_mid_off=+0.055, z_top_off=-0.06,
        ),
        # 1: Front bumper corner / headlights zone
        make_body_station(
            z_base=2.04, w_max=0.87, y_floor=0.15, y_rocker=0.175, x_tub=0.64,
            y_low=0.33, y_mid=0.48, y_sh=0.60, y_belt=0.66, y_top=0.665,
            w_belt_ratio=0.88, w_top_ratio=0.53,
            z_low_off=-0.01, z_mid_off=+0.02, z_top_off=-0.02,
            power_bulge=0.014,
        ),
        # 2: Front edge of front wheel arch
        make_body_station(
            z_base=1.73, w_max=0.930, y_floor=0.15, y_rocker=0.21, x_tub=0.55,
            y_low=0.39, y_mid=0.57, y_sh=0.70, y_belt=0.74, y_top=0.735,
            w_belt_ratio=0.90, w_top_ratio=0.54,
            in_arch=True, power_bulge=0.022,
        ),
        # 3: Front wheel arch 45 deg
        make_body_station(
            z_base=1.59, w_max=0.940, y_floor=0.155, y_rocker=arch_y(1.59, Z_FRONT, 0.398), x_tub=0.50,
            y_low=arch_y(1.59, Z_FRONT, 0.398) + 0.052, y_mid=0.70, y_sh=0.75, y_belt=0.768, y_top=0.755,
            w_belt_ratio=0.91, w_top_ratio=0.54,
            in_arch=True, power_bulge=0.025,
        ),
        # 4: Front wheel arch apex (Z = +1.34)
        make_body_station(
            z_base=1.34, w_max=0.940, y_floor=0.155, y_rocker=arch_y(1.34, Z_FRONT, 0.398), x_tub=0.49,
            y_low=arch_y(1.34, Z_FRONT, 0.398) + 0.042, y_mid=0.775, y_sh=0.792, y_belt=0.790, y_top=0.778,
            w_belt_ratio=0.91, w_top_ratio=0.54,
            in_arch=True, power_bulge=0.026,
        ),
        # 5: Front wheel arch 135 deg
        make_body_station(
            z_base=1.09, w_max=0.930, y_floor=0.155, y_rocker=arch_y(1.09, Z_FRONT, 0.398), x_tub=0.50,
            y_low=arch_y(1.09, Z_FRONT, 0.398) + 0.052, y_mid=0.71, y_sh=0.778, y_belt=0.802, y_top=0.795,
            w_belt_ratio=0.91, w_top_ratio=0.54,
            in_arch=True, power_bulge=0.020,
        ),
        # 6: Rear edge of front wheel arch
        make_body_station(
            z_base=0.93, w_max=0.910, y_floor=0.15, y_rocker=0.19, x_tub=0.58,
            y_low=0.39, y_mid=0.58, y_sh=0.745, y_belt=0.812, y_top=0.810,
            w_belt_ratio=0.91, w_top_ratio=0.54,
            in_arch=True, power_bulge=0.012,
        ),
        # 7: Cowl / windshield base / front door (smooth flush transition into greenhouse!)
        make_body_station(
            z_base=0.54, w_max=0.885, y_floor=0.145, y_rocker=0.165, x_tub=0.72,
            y_low=0.35, y_mid=0.57, y_sh=0.75, y_belt=0.828, y_top=0.830,
            w_belt_ratio=0.91, w_top_ratio=0.55,
        ),
        # 8: Mid-rear door (Coke-bottle waist transitioning to wide A80 haunches!)
        make_body_station(
            z_base=-0.34, w_max=0.900, y_floor=0.145, y_rocker=0.168, x_tub=0.72,
            y_low=0.36, y_mid=0.59, y_sh=0.77, y_belt=0.862, y_top=0.850,
            w_belt_ratio=0.90, w_top_ratio=0.55,
        ),
        # 9: Front edge of rear wheel arch (muscular rear haunch swell!)
        make_body_station(
            z_base=-0.90, w_max=0.945, y_floor=0.15, y_rocker=0.22, x_tub=0.56,
            y_low=0.40, y_mid=0.61, y_sh=0.795, y_belt=0.892, y_top=0.870,
            w_belt_ratio=0.88, w_top_ratio=0.54,
            in_arch=True,
        ),
        # 10: Rear wheel arch 45 deg
        make_body_station(
            z_base=-1.04, w_max=0.958, y_floor=0.155, y_rocker=arch_y(-1.04, Z_REAR, 0.405), x_tub=0.50,
            y_low=arch_y(-1.04, Z_REAR, 0.405) + 0.052, y_mid=0.73, y_sh=0.83, y_belt=0.902, y_top=0.882,
            w_belt_ratio=0.87, w_top_ratio=0.54,
            in_arch=True,
        ),
        # 11: Rear wheel arch apex (Z = -1.30, widest A80 hips!)
        make_body_station(
            z_base=-1.30, w_max=0.962, y_floor=0.155, y_rocker=arch_y(-1.30, Z_REAR, 0.405), x_tub=0.49,
            y_low=arch_y(-1.30, Z_REAR, 0.405) + 0.042, y_mid=0.795, y_sh=0.855, y_belt=0.908, y_top=0.892,
            w_belt_ratio=0.87, w_top_ratio=0.54,
            in_arch=True,
        ),
        # 12: Rear wheel arch 135 deg
        make_body_station(
            z_base=-1.56, w_max=0.946, y_floor=0.16, y_rocker=arch_y(-1.56, Z_REAR, 0.405), x_tub=0.50,
            y_low=arch_y(-1.56, Z_REAR, 0.405) + 0.052, y_mid=0.73, y_sh=0.835, y_belt=0.902, y_top=0.896,
            w_belt_ratio=0.87, w_top_ratio=0.54,
            in_arch=True,
        ),
        # 13: Rear edge of rear wheel arch
        make_body_station(
            z_base=-1.70, w_max=0.922, y_floor=0.17, y_rocker=0.22, x_tub=0.58,
            y_low=0.41, y_mid=0.61, y_sh=0.80, y_belt=0.895, y_top=0.900,
            w_belt_ratio=0.88, w_top_ratio=0.54,
            in_arch=True,
        ),
        # 14: Rear quarter / trunk deck / outer taillight wraparound
        make_body_station(
            z_base=-2.08, w_max=0.845, y_floor=0.195, y_rocker=0.24, x_tub=0.62,
            y_low=0.40, y_mid=0.56, y_sh=0.74, y_belt=0.855, y_top=0.885,
            w_belt_ratio=0.88, w_top_ratio=0.54,
            z_low_off=-0.02, z_mid_off=-0.05, z_top_off=-0.02,
        ),
        # 15: Rear bumper tail cap (rounded bumper + flat-ish taillight fascia above it)
        make_body_station(
            z_base=-2.23, w_max=0.680, y_floor=0.23, y_rocker=0.28, x_tub=0.46,
            y_low=0.41, y_mid=0.53, y_sh=0.69, y_belt=0.79, y_top=0.82,
            w_belt_ratio=0.86, w_top_ratio=0.52,
            z_low_off=-0.01, z_mid_off=-0.045, z_top_off=+0.02,
        ),
    ]

    bm_body = bmesh.new()

    def body_mat_fn(s_idx, half_k):
        return 1 if half_k <= 1 else 0

    def body_crease_fn(bm, rings, n_pts, ring_len, crease_layer):
        arch_stations = {2, 3, 4, 5, 6, 9, 10, 11, 12, 13}
        for s in range(len(rings) - 1):
            if s in arch_stations or (s + 1) in arch_stations:
                for k in (3, ring_len - 3):
                    e = bm.edges.get((rings[s][k], rings[s + 1][k]))
                    if e is not None:
                        e[crease_layer] = 0.48

    loft_symmetric_shell(
        bm_body, body_stations, cap_front=True, cap_rear=True,
        mat_idx_fn=body_mat_fn, crease_edges_fn=body_crease_fn,
    )

    obj_body = create_mesh_obj("Supra_Body", bm_body, mat=None, smooth=True)
    obj_body.data.materials.append(mat_body)  # 0
    obj_body.data.materials.append(mat_trim)  # 1

    sub_body = obj_body.modifiers.new("Subsurf", "SUBSURF")
    sub_body.levels = 2
    sub_body.render_levels = 2
    apply_modifiers(obj_body)

    # =========================================================================
    # B. SEAMLESS SCULPTED FASTBACK GREENHOUSE (Glass + Roof + Flush A/B/C Pillars)
    #    All pillars, window moldings, painted roof & curved glass share the
    #    EXACT same smooth Subsurf Level 2 surface — zero floating tubes!
    # =========================================================================
    # 6 half-profile points (5 spans per side):
    #   0: inner base (0, y_bot - 0.04) -> hidden inside body
    #   1: lower sill tucked smoothly inside lower body beltline
    #   2: beltline trim edge (narrow black window trim)
    #   3: mid side window (strong sporty tumblehome!)
    #   4: roof outer rail / A-pillar & C-pillar strip
    #   5: roof / windshield / fastback glass centerline
    # Materials on Supra_Greenhouse:
    #   0 = GlassTint, 1 = BodyPaint (roof + C-pillar outer), 2 = DarkTrim (A/B pillars & molding)

    def make_canopy_station(z_bot, z_top, w_bot, w_roof, y_bot, y_roof):
        p0 = (0.0, y_bot - 0.04, z_bot)
        p1 = (w_bot, y_bot - 0.015, z_bot)
        p2 = (w_bot * 0.96 + w_roof * 0.04, y_bot + (y_roof - y_bot) * 0.14, z_bot * 0.86 + z_top * 0.14)
        p3 = (w_bot * 0.56 + w_roof * 0.44, y_bot + (y_roof - y_bot) * 0.62, z_bot * 0.40 + z_top * 0.60)
        p4 = (w_roof, y_roof - 0.022, z_top)
        p5 = (0.0, y_roof, z_top)
        return [p0, p1, p2, p3, p4, p5]

    # 8 stations -> 7 longitudinal spans:
    #   span 0: front windshield rake (glass center, A-pillar edge)
    #   span 1: front door window + front roof panel
    #   span 2: narrow B-pillar strip + mid roof panel
    #   span 3: rear quarter side glass + rear roof panel
    #   span 4: C-pillar transition + upper fastback hatch glass
    #   span 5: mid fastback rear glass
    #   span 6: lower fastback hatch blending seamlessly into trunk deck
    canopy_stations = [
        # 0: Windshield cowl base (tucked cleanly into hood at z=+0.70, y=0.805)
        make_canopy_station(z_bot=0.70,  z_top=0.68,  w_bot=0.73, w_roof=0.59, y_bot=0.795, y_roof=0.822),
        # 1: Windshield top / A-pillar top (z=-0.02, y=1.248)
        make_canopy_station(z_bot=0.30,  z_top=-0.02, w_bot=0.77, w_roof=0.58, y_bot=0.820, y_roof=1.248),
        # 2: Front edge of B-pillar / roof peak (y=1.270)
        make_canopy_station(z_bot=-0.38, z_top=-0.46, w_bot=0.78, w_roof=0.57, y_bot=0.852, y_roof=1.270),
        # 3: Rear edge of B-pillar (narrow 12cm B-pillar band!)
        make_canopy_station(z_bot=-0.50, z_top=-0.58, w_bot=0.78, w_roof=0.56, y_bot=0.860, y_roof=1.262),
        # 4: Rear of roof panel / C-pillar top (z=-0.82, y=1.225)
        make_canopy_station(z_bot=-0.82, z_top=-0.84, w_bot=0.77, w_roof=0.54, y_bot=0.875, y_roof=1.225),
        # 5: Mid fastback rear glass
        make_canopy_station(z_bot=-1.34, z_top=-1.38, w_bot=0.74, w_roof=0.51, y_bot=0.885, y_roof=1.045),
        # 6: Rear hatch base tucked cleanly into rear deck at z=-1.84
        make_canopy_station(z_bot=-1.84, z_top=-1.84, w_bot=0.66, w_roof=0.46, y_bot=0.865, y_roof=0.892),
    ]

    bm_canopy = bmesh.new()

    def canopy_mat_fn(s_idx, half_k):
        if half_k <= 1:
            return 2  # DarkTrim
        if half_k == 4:
            if s_idx in (1, 2, 3):
                return 1  # Glossy BodyPaint roof panel!
            return 0      # Windshield (0) and Fastback rear glass (4, 5)
        if half_k == 3:
            if s_idx == 0:
                return 2  # Gloss black A-pillar frame
            if s_idx in (1, 2, 3, 4, 5):
                return 1  # Painted roof rail & fastback C-pillar surround
        if half_k == 2:
            if s_idx == 2:
                return 2  # Sleek black B-pillar!
            if s_idx in (4, 5):
                return 2  # Fastback rear pillar lower border
            return 0      # Side window GlassTint
        return 0

    loft_symmetric_shell(
        bm_canopy, canopy_stations, cap_front=True, cap_rear=True, mat_idx_fn=canopy_mat_fn,
    )

    obj_canopy = create_mesh_obj("Supra_Greenhouse", bm_canopy, mat=None, smooth=True)
    obj_canopy.data.materials.append(mat_glass)  # 0
    obj_canopy.data.materials.append(mat_body)   # 1
    obj_canopy.data.materials.append(mat_trim)   # 2

    sub_canopy = obj_canopy.modifiers.new("Subsurf", "SUBSURF")
    sub_canopy.levels = 2
    sub_canopy.render_levels = 2
    apply_modifiers(obj_canopy)

    # =========================================================================
    # C. RECESSED FRONT INTAKE, INTERCOOLER, SPLITTER, SIDE SKIRTS, DIFFUSER, EXHAUSTS
    # =========================================================================
    # Materials: 0 = DarkTrim, 1 = WingBlack, 2 = ChromeMetal, 3 = BodyPaint
    bm_trim = bmesh.new()

    # Recessed A80 Front Lower Intake Mouth (tucked cleanly BEHIND the overhanging nose at z=+2.25!)
    # Dark grille surround pocket at z=+2.18..+2.21
    add_box_bmesh(bm_trim, 0.0, 0.255, 2.175, 0.86, 0.145, 0.07, mat_idx=0)
    # Metallic front-mount intercooler core recessed inside mouth
    add_box_bmesh(bm_trim, 0.0, 0.252, 2.202, 0.72, 0.115, 0.025, mat_idx=2)
    # Horizontal black intake slats across intercooler
    for k in range(4):
        fy = 0.212 + k * 0.026
        add_box_bmesh(bm_trim, 0.0, fy, 2.216, 0.76, 0.008, 0.012, mat_idx=0)
    # Side brake-cooling intake ducts conformed to bumper corners
    for s in (1.0, -1.0):
        add_box_bmesh(bm_trim, s * 0.56, 0.260, 2.125, 0.19, 0.11, 0.06, rot_y=s * 0.36, mat_idx=0)

    # Sleek curved aerodynamic Front Lip Splitter (flush under nose, Z max ~ +2.26)
    lip_pts = [
        (0.0, 2.26), (0.34, 2.25), (0.60, 2.19), (0.78, 2.07), (0.86, 1.92), (0.88, 1.76)
    ]
    lip_loop = list(lip_pts) + [(-x, z) for x, z in reversed(lip_pts[1:])]
    ltf, lbf, ltb, lbb = [], [], [], []
    for x, z in lip_loop:
        ltf.append(bm_trim.verts.new(pt(x, 0.155, z)))
        lbf.append(bm_trim.verts.new(pt(x, 0.128, z + 0.006)))
        ltb.append(bm_trim.verts.new(pt(x * 0.88, 0.155, z - 0.10)))
        lbb.append(bm_trim.verts.new(pt(x * 0.88, 0.132, z - 0.10)))
    for i in range(len(lip_loop) - 1):
        for quad in (
            (ltf[i], ltf[i + 1], lbf[i + 1], lbf[i]),
            (ltb[i], ltb[i + 1], ltf[i + 1], ltf[i]),
            (lbf[i], lbf[i + 1], lbb[i + 1], lbb[i]),
        ):
            f = bm_trim.faces.new(quad)
            f.material_index = 1  # WingBlack
            f.smooth = True

    # Sleek flush lower aero Side Skirts + Rear Fender Scoop + Flush Door Handles
    for s in (1.0, -1.0):
        # Tucked aero rocker blade (flush with rocker width ~0.85, never sticking out awkwardly)
        add_box_bmesh(bm_trim, s * 0.855, 0.145, 0.02, 0.065, 0.036, 1.78, mat_idx=1)
        # Subtle recessed A80 rear brake duct scoop conformed to side fender ahead of rear wheel
        hit_s, norm_s = sample_surface(obj_body, (s * 1.15, 0.34, -0.78), (-s, 0.0, 0.0))
        add_box_bmesh(bm_trim, hit_s.x - s * 0.004, 0.34, -0.78, 0.022, 0.11, 0.14, rot_y=s * 0.08, mat_idx=0)
        # Sleek flush door handle conformed to door surface
        hit_h, _ = sample_surface(obj_body, (s * 1.15, 0.76, -0.24), (-s, 0.0, 0.0))
        add_box_bmesh(bm_trim, hit_h.x + s * 0.002, 0.76, -0.24, 0.016, 0.028, 0.11, mat_idx=0)

    # Rear Bumper Diffuser + Vertical Aero Strakes + License Plate Recess
    add_box_bmesh(bm_trim, 0.0, 0.22, -2.18, 1.22, 0.145, 0.14, mat_idx=0)
    add_box_bmesh(bm_trim, 0.0, 0.295, -2.225, 1.24, 0.022, 0.06, mat_idx=1)
    for fx in (-0.27, -0.09, 0.09, 0.27):
        add_box_bmesh(bm_trim, fx, 0.195, -2.205, 0.016, 0.105, 0.15, mat_idx=1)
    # Recessed rear license plate pocket
    hit_lp, _ = sample_surface(obj_body, (0.0, 0.45, -2.40), (0.0, 0.0, 1.0))
    add_box_bmesh(bm_trim, 0.0, 0.45, hit_lp.z + 0.008, 0.36, 0.145, 0.025, mat_idx=0)

    # Dual Big Polished Chrome Sports Exhaust Mufflers protruding cleanly to Z = -2.275
    for s in (1.0, -1.0):
        add_cylinder_along_z(
            bm_trim, s * 0.46, 0.215, -1.88, -2.12, 0.070, 0.070, segs=14, mat_idx=2, smooth=True
        )
        add_tube_along_z(
            bm_trim, s * 0.46, 0.215, -2.11, -2.275, r_outer=0.056, r_inner=0.046, segs=16,
            mat_outer=2, mat_inner=0,
        )

    # Sleek Aerodynamic Side Mirrors (tight width ~±0.96m)
    for s in (1.0, -1.0):
        add_pillar_beam(
            bm_trim,
            (s * 0.79, 0.83, 0.38),
            (s * 0.885, 0.885, 0.35),
            width=0.026, depth=0.042, mat_idx=3,
        )
        m_mat = (
            Matrix.Translation(pt(s * 0.915, 0.895, 0.335))
            @ Matrix.Rotation(-s * 0.18, 4, "Z")
            @ Matrix.Diagonal((0.068, 0.062, 0.042, 1.0))
        )
        ret = bmesh.ops.create_uvsphere(bm_trim, u_segments=10, v_segments=6, radius=1.0, matrix=m_mat)
        vs = set(ret["verts"])
        for f in bm_trim.faces:
            if all(v in vs for v in f.verts):
                f.material_index = 3  # BodyPaint
                f.smooth = True
        add_box_bmesh(bm_trim, s * 0.915, 0.895, 0.285, 0.10, 0.058, 0.012, rot_y=s * 0.18, mat_idx=0)

    obj_trim = create_mesh_obj("Supra_AeroTrim", bm_trim, mat=None, smooth=True)
    obj_trim.data.materials.append(mat_trim)    # 0
    obj_trim.data.materials.append(mat_wing)    # 1
    obj_trim.data.materials.append(mat_chrome)  # 2
    obj_trim.data.materials.append(mat_body)    # 3

    # =========================================================================
    # D. SURFACE-CONFORMED FLUSH A80 TWIN/TRIPLE-PROJECTOR HEADLIGHTS
    #    Raycasted directly onto the subsurfaced front fenders so they hug the
    #    body with ZERO bug-eye bulge!
    # =========================================================================
    # Materials: 0 = DarkTrim, 1 = ChromeMetal, 2 = HeadLightLens
    bm_hl = bmesh.new()
    for s in (1.0, -1.0):
        # Build a curved almond-shaped flush headlight recess conformed to the fender!
        # Grid of 5 along cluster length x 3 across height, projected onto Supra_Body
        u_vals = [-1.0, -0.5, 0.0, 0.5, 1.0]
        v_vals = [-1.0, 0.0, 1.0]
        grid_front = []
        grid_back = []
        for iu, u in enumerate(u_vals):
            # Cluster sweeps from inner-front (x=0.47, z=2.14) to outer-rear (x=0.80, z=1.90)
            cx = s * (0.635 + 0.155 * u)
            cz = 2.025 - 0.115 * u
            # Almond taper in height
            h_scale = math.sqrt(max(0.12, 1.0 - 0.82 * u * u))
            row_f, row_b = [], []
            for v in v_vals:
                # Offset along slope tangent
                py = 0.62 + 0.055 * v * h_scale - 0.020 * u
                # Cast ray from slightly above & forward onto body surface
                origin = (cx + s * 0.08, py + 0.25, cz + 0.25)
                direction = (-s * 0.18, -0.78, -0.60)
                hit, norm = sample_surface(obj_body, origin, direction)
                pf = hit + norm * 0.005   # flush 5mm proud dark surround
                pb = hit - norm * 0.015   # embedded inside fender
                row_f.append(bm_hl.verts.new(pt(pf.x, pf.y, pf.z)))
                row_b.append(bm_hl.verts.new(pt(pb.x, pb.y, pb.z)))
            grid_front.append(row_f)
            grid_back.append(row_b)

        for i in range(len(u_vals) - 1):
            for j in range(len(v_vals) - 1):
                q = (grid_front[i][j], grid_front[i + 1][j], grid_front[i + 1][j + 1], grid_front[i][j + 1])
                if s < 0:
                    q = tuple(reversed(q))
                f = bm_hl.faces.new(q)
                f.material_index = 0  # DarkTrim housing
                f.smooth = True
        # Perimeter lip connecting front face into fender
        perim = (
            [(i, 0) for i in range(len(u_vals))]
            + [(len(u_vals) - 1, j) for j in range(1, len(v_vals))]
            + [(i, len(v_vals) - 1) for i in range(len(u_vals) - 2, -1, -1)]
            + [(0, j) for j in range(len(v_vals) - 2, 0, -1)]
        )
        for k in range(len(perim)):
            i0, j0 = perim[k]
            i1, j1 = perim[(k + 1) % len(perim)]
            q = (grid_front[i0][j0], grid_front[i1][j1], grid_back[i1][j1], grid_back[i0][j0])
            f = bm_hl.faces.new(q)
            f.material_index = 0
            f.smooth = True

        # 3 crisp A80 projector optics seated cleanly on the conformed glossy dark housing
        pod_u = [(-0.52, 0.030), (0.02, 0.036), (0.54, 0.028)]
        for pu, pr in pod_u:
            cx = s * (0.635 + 0.155 * pu)
            cz = 2.025 - 0.115 * pu
            py = 0.62 - 0.020 * pu
            hit, norm = sample_surface(obj_body, (cx + s * 0.08, py + 0.25, cz + 0.25), (-s * 0.18, -0.78, -0.60))
            pod_norm = (norm * 0.45 + Vector((s * 0.18, 0.18, 0.96))).normalized()
            pod_center = hit + norm * 0.011
            add_oriented_torus(
                bm_hl, pod_center, pod_norm, major_r=pr, minor_r=0.006,
                major_segs=10, minor_segs=4, mat_idx=1,
            )
            add_oriented_dome_disc(
                bm_hl, pod_center + pod_norm * 0.002, pod_norm, radius=pr * 0.86, dome=0.010,
                segs=10, mat_idx=2,
            )

    obj_hl = create_mesh_obj("Supra_HeadLights", bm_hl, mat=None, smooth=True)
    obj_hl.data.materials.append(mat_glass)      # 0 (glossy dark smoked headlight cover surround!)
    obj_hl.data.materials.append(mat_chrome)     # 1
    obj_hl.data.materials.append(mat_headlight)  # 2

    # =========================================================================
    # E. SURFACE-CONFORMED ICONIC A80 SMOKED TAILLIGHTS + `TailLight_Glow`
    #    Raycasted directly onto the rear fascia so ALL 4 round pods on each side
    #    are 100% crisp, unobstructed, and wrap seamlessly around the rear corners!
    # =========================================================================
    bm_tl_house = bmesh.new()
    bm_tl_glow = bmesh.new()

    for s in (1.0, -1.0):
        # 1. Curved Smoked Acrylic Taillight Bar with softly tapered ends conformed to rear fascia
        bar_specs = [
            (0.19, 0.652, 0.748),
            (0.24, 0.638, 0.762),
            (0.42, 0.636, 0.764),
            (0.60, 0.638, 0.762),
            (0.71, 0.648, 0.752),
            (0.75, 0.665, 0.735),
        ]
        rings_tl = []
        for bx, yb, yt in bar_specs:
            hb, nb = sample_surface(obj_body, (s * bx, yb, -2.55), (0.0, 0.0, 1.0))
            ht, nt = sample_surface(obj_body, (s * bx, yt, -2.55), (0.0, 0.0, 1.0))
            n_avg = (nb + nt).normalized()
            n_out = Vector((n_avg.x * 0.65, 0.0, min(-0.55, n_avg.z))).normalized()

            p_bf = hb - n_out * 0.024
            p_br = hb + n_out * 0.015
            p_tr = ht + n_out * 0.015
            p_tf = ht - n_out * 0.024
            rings_tl.append([
                bm_tl_house.verts.new(pt(p_bf.x, p_bf.y, p_bf.z)),
                bm_tl_house.verts.new(pt(p_br.x, p_br.y, p_br.z)),
                bm_tl_house.verts.new(pt(p_tr.x, p_tr.y, p_tr.z)),
                bm_tl_house.verts.new(pt(p_tf.x, p_tf.y, p_tf.z)),
            ])

        for i in range(len(rings_tl) - 1):
            r0, r1 = rings_tl[i], rings_tl[i + 1]
            for k in range(4):
                nk = (k + 1) % 4
                quad = (r0[k], r0[nk], r1[nk], r1[k]) if s > 0 else (r1[k], r1[nk], r0[nk], r0[k])
                f = bm_tl_house.faces.new(quad)
                f.material_index = 0  # TailLightSmoked
                f.smooth = True
        bm_tl_house.faces.new(rings_tl[0] if s < 0 else list(reversed(rings_tl[0]))).material_index = 0
        bm_tl_house.faces.new(rings_tl[-1] if s > 0 else list(reversed(rings_tl[-1]))).material_index = 0

        # 2. Four distinct round ruby-red A80 taillight pods per side (8 total!)
        pod_xs = [
            (0.265, 0.036),
            (0.390, 0.040),
            (0.520, 0.040),
            (0.645, 0.035),
        ]
        for px, pr in pod_xs:
            hit, norm = sample_surface(obj_body, (s * px, 0.700, -2.55), (0.0, 0.0, 1.0))
            n_out = Vector((norm.x * 0.65, 0.0, min(-0.55, norm.z))).normalized()

            bez_center = hit + n_out * 0.016
            add_oriented_torus(
                bm_tl_house, bez_center, n_out, major_r=pr + 0.008, minor_r=0.007,
                major_segs=12, minor_segs=4, mat_idx=1,
            )

            glow_center = hit + n_out * 0.021
            add_oriented_torus(
                bm_tl_glow, glow_center, n_out, major_r=pr, minor_r=0.010,
                major_segs=12, minor_segs=5, mat_idx=0,
            )
            add_oriented_dome_disc(
                bm_tl_glow, glow_center - n_out * 0.002, n_out, radius=pr * 0.80, dome=0.010,
                segs=12, mat_idx=0,
            )

    hit_c, _ = sample_surface(obj_body, (0.0, 0.700, -2.55), (0.0, 0.0, 1.0))
    add_box_bmesh(bm_tl_house, 0.0, 0.700, hit_c.z - 0.004, 0.40, 0.088, 0.035, mat_idx=1)

    obj_tl_house = create_mesh_obj("Supra_TailLightHousing", bm_tl_house, mat=None, smooth=True)
    obj_tl_house.data.materials.append(mat_tail_smoked)  # 0
    obj_tl_house.data.materials.append(mat_trim)         # 1

    obj_tl_glow = create_mesh_obj("TailLight_Glow", bm_tl_glow, mat=mat_tail_glow, smooth=True)

    # =========================================================================
    # F. SLEEK, AGGRESSIVE BLACK GT / SUPRA REAR WING (Top at Y = 1.48m)
    # =========================================================================
    bm_wing = bmesh.new()

    airfoil_2d = [
        (0.145, -0.004),
        (0.095,  0.020),
        (0.010,  0.024),
        (-0.085, 0.030),
        (-0.150, 0.044),
        (-0.154, 0.032),
        (-0.075, 0.008),
        (0.035, -0.016),
        (0.120, -0.016),
    ]
    blade_xs = [-0.84, -0.62, -0.32, 0.0, 0.32, 0.62, 0.84]
    blade_rings = []
    for bx in blade_xs:
        t = abs(bx) / 0.84
        y_center = 1.340 + 0.030 * (t * t)
        z_center = -2.055 - 0.042 * (t * t)
        chord_scale = 1.0 - 0.06 * (t * t)
        ring = [
            bm_wing.verts.new(pt(bx, y_center + dy, z_center + dz * chord_scale))
            for dz, dy in airfoil_2d
        ]
        blade_rings.append(ring)

    for i in range(len(blade_rings) - 1):
        r0, r1 = blade_rings[i], blade_rings[i + 1]
        n = len(r0)
        for k in range(n):
            nk = (k + 1) % n
            f = bm_wing.faces.new((r0[k], r0[nk], r1[nk], r1[k]))
            f.material_index = 0
            f.smooth = True
    bm_wing.faces.new(list(reversed(blade_rings[0]))).material_index = 0
    bm_wing.faces.new(blade_rings[-1]).material_index = 0

    # 2. Aggressive sculpted GT Side Endplates (top cleanly at Y = 1.480m!)
    endplate_2d = [
        (0.185, 1.305),
        (0.165, 1.398),
        (-0.020, 1.458),
        (-0.185, 1.480),
        (-0.195, 1.280),
        (-0.015, 1.265),
    ]
    for s in (1.0, -1.0):
        x_in = s * 0.834
        x_out = s * 0.848
        r_in = [bm_wing.verts.new(pt(x_in, ey, -2.090 + ez)) for ez, ey in endplate_2d]
        r_out = [bm_wing.verts.new(pt(x_out, ey, -2.090 + ez)) for ez, ey in endplate_2d]
        n = len(endplate_2d)
        for k in range(n):
            nk = (k + 1) % n
            quad = (r_in[k], r_in[nk], r_out[nk], r_out[k]) if s > 0 else (r_out[k], r_out[nk], r_in[nk], r_in[k])
            f = bm_wing.faces.new(quad)
            f.material_index = 0
            f.smooth = False
        bm_wing.faces.new(list(reversed(r_in)) if s > 0 else r_in).material_index = 0
        bm_wing.faces.new(r_out if s > 0 else list(reversed(r_out))).material_index = 0

    # 3. Sleek, thin swept CNC-style Twin GT Struts
    strut_profile = [
        (0.875, -1.94, -2.06),
        (1.030, -1.98, -2.08),
        (1.200, -2.01, -2.10),
        (1.345, -2.03, -2.11),
    ]
    for s in (1.0, -1.0):
        sx = s * 0.50
        half_t = 0.009
        strut_rings = []
        for sy, zf, zb in strut_profile:
            strut_rings.append([
                bm_wing.verts.new(pt(sx - half_t, sy, zf)),
                bm_wing.verts.new(pt(sx + half_t, sy, zf)),
                bm_wing.verts.new(pt(sx + half_t, sy, zb)),
                bm_wing.verts.new(pt(sx - half_t, sy, zb)),
            ])
        for i in range(len(strut_rings) - 1):
            r0, r1 = strut_rings[i], strut_rings[i + 1]
            for k in range(4):
                nk = (k + 1) % 4
                f = bm_wing.faces.new((r0[k], r0[nk], r1[nk], r1[k]))
                f.material_index = 0
                f.smooth = False
        add_box_bmesh(bm_wing, sx, 0.880, -2.00, 0.055, 0.018, 0.16, mat_idx=0)

    obj_wing = create_mesh_obj("Supra_RearWing", bm_wing, mat=mat_wing, smooth=True)

    # =========================================================================
    # G. STATIONARY RED BRAKE CALIPERS (attached to chassis, stay fixed when wheels spin!)
    # =========================================================================
    bm_cal = bmesh.new()
    caliper_positions = [
        (+X_WHEEL_F - 0.015, WHEEL_Y + 0.04, Z_FRONT - 0.125),
        (-X_WHEEL_F + 0.015, WHEEL_Y + 0.04, Z_FRONT - 0.125),
        (+X_WHEEL_R - 0.020, WHEEL_Y + 0.04, Z_REAR + 0.125),
        (-X_WHEEL_R + 0.020, WHEEL_Y + 0.04, Z_REAR + 0.125),
    ]
    for cx, cy, cz in caliper_positions:
        add_box_bmesh(bm_cal, cx, cy, cz, 0.052, 0.135, 0.078, rot_x=0.25, mat_idx=0)
    create_mesh_obj("Supra_BrakeCalipers", bm_cal, mat=mat_caliper, smooth=False)

    # =========================================================================
    # H. FOUR SEPARATE WHEEL OBJECTS (Wheel_FL, Wheel_FR, Wheel_RL, Wheel_RR)
    #    Origin at exact wheel hub center, rotational axis = X-axis, bottom at Y = 0.000!
    # =========================================================================
    def create_wheel(name, wx, wy, wz, tire_w, out_sign):
        bm = bmesh.new()
        r_tire = WHEEL_R       # exact 0.330m -> bottom at Y = 0.0000!
        r_rim = 0.228
        hw = tire_w * 0.5
        segs = 20

        # 1. Smooth rounded Tire profile (max radius exact r_tire = 0.330m)
        tire_prof = [
            (-out_sign * (hw - 0.022), r_rim - 0.006),
            (-out_sign * (hw - 0.004), r_rim + 0.028),
            (-out_sign * (hw),         r_tire - 0.026),
            (-out_sign * (hw - 0.024), r_tire),
            (out_sign * (hw - 0.024),  r_tire),
            (out_sign * (hw),          r_tire - 0.026),
            (out_sign * (hw - 0.004),  r_rim + 0.028),
            (out_sign * (hw - 0.022),  r_rim - 0.006),
        ]
        if out_sign < 0:
            tire_prof = list(reversed(tire_prof))

        t_rings = []
        for lx, rr in tire_prof:
            t_rings.append([
                bm.verts.new(pt(lx, rr * math.cos(2.0 * math.pi * i / segs), rr * math.sin(2.0 * math.pi * i / segs)))
                for i in range(segs)
            ])
        for p in range(len(t_rings) - 1):
            r0, r1 = t_rings[p], t_rings[p + 1]
            for i in range(segs):
                ni = (i + 1) % segs
                f = bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
                f.material_index = 0  # TireRubber
                f.smooth = True

        # 2. Deep-dish Stepped Outer Barrel & Polished Chrome Lip
        dish_depth = 0.068 if tire_w > 0.27 else 0.050
        x_lip_out = out_sign * (hw - 0.012)
        x_face = x_lip_out - out_sign * dish_depth
        x_barrel_in = -out_sign * (hw - 0.022)

        barrel_prof = [
            (x_barrel_in, r_rim - 0.008, 3),
            (x_barrel_in, r_rim - 0.022, 3),
            (x_face,      r_rim - 0.024, 1),
            (x_face,      r_rim - 0.012, 2),
            (x_lip_out,   r_rim - 0.010, 2),
            (x_lip_out + out_sign * 0.004, r_rim + 0.002, 2),
        ]
        if out_sign < 0:
            barrel_prof = list(reversed(barrel_prof))

        b_rings = []
        for lx, rr, _ in barrel_prof:
            b_rings.append([
                bm.verts.new(pt(lx, rr * math.cos(2.0 * math.pi * i / segs), rr * math.sin(2.0 * math.pi * i / segs)))
                for i in range(segs)
            ])
        for p in range(len(b_rings) - 1):
            r0, r1 = b_rings[p], b_rings[p + 1]
            m_i = barrel_prof[p][2]
            for i in range(segs):
                ni = (i + 1) % segs
                f = bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
                f.material_index = m_i
                f.smooth = True

        # 3. Center Hub + Chrome Cap
        x_hub_out = x_face + out_sign * 0.016
        x_hub_in = x_face - out_sign * 0.042
        hub_segs = 14
        h_out, h_in = [], []
        for i in range(hub_segs):
            a = 2.0 * math.pi * i / hub_segs
            h_out.append(bm.verts.new(pt(x_hub_out, 0.060 * math.cos(a), 0.060 * math.sin(a))))
            h_in.append(bm.verts.new(pt(x_hub_in, 0.070 * math.cos(a), 0.070 * math.sin(a))))
        for i in range(hub_segs):
            ni = (i + 1) % hub_segs
            f = bm.faces.new((h_in[i], h_in[ni], h_out[ni], h_out[i]))
            f.material_index = 1
            f.smooth = True
        bm.faces.new(h_out if out_sign > 0 else list(reversed(h_out))).material_index = 2

        # 4. 6 Concave JDM Spokes (TE37-inspired!)
        for k in range(6):
            ang = 2.0 * math.pi * k / 6
            ca, sa = math.cos(ang), math.sin(ang)
            ty, tz = -sa, ca
            r0_s, r1_s = 0.055, r_rim - 0.016
            w0_s, w1_s = 0.022, 0.017
            thick = 0.018
            x0 = x_hub_out - out_sign * 0.012
            x1 = x_face + out_sign * 0.004

            c0 = [
                bm.verts.new(pt(x0 - out_sign * thick, r0_s * ca - w0_s * ty, r0_s * sa - w0_s * tz)),
                bm.verts.new(pt(x0 - out_sign * thick, r0_s * ca + w0_s * ty, r0_s * sa + w0_s * tz)),
                bm.verts.new(pt(x0,                    r0_s * ca + w0_s * ty, r0_s * sa + w0_s * tz)),
                bm.verts.new(pt(x0,                    r0_s * ca - w0_s * ty, r0_s * sa - w0_s * tz)),
            ]
            c1 = [
                bm.verts.new(pt(x1 - out_sign * thick, r1_s * ca - w1_s * ty, r1_s * sa - w1_s * tz)),
                bm.verts.new(pt(x1 - out_sign * thick, r1_s * ca + w1_s * ty, r1_s * sa + w1_s * tz)),
                bm.verts.new(pt(x1,                    r1_s * ca + w1_s * ty, r1_s * sa + w1_s * tz)),
                bm.verts.new(pt(x1,                    r1_s * ca - w1_s * ty, r1_s * sa - w1_s * tz)),
            ]
            for j in range(4):
                nj = (j + 1) % 4
                f = bm.faces.new((c0[j], c0[nj], c1[nj], c1[j]))
                f.material_index = 1  # AlloyRim
                f.smooth = False

        # 5. Metallic Brake Rotor behind spokes
        x_rot_out = x_face - out_sign * 0.036
        x_rot_in = x_rot_out - out_sign * 0.016
        r_rotor = 0.168
        rot_segs = 16
        ro, ri = [], []
        for i in range(rot_segs):
            a = 2.0 * math.pi * i / rot_segs
            ro.append(bm.verts.new(pt(x_rot_out, r_rotor * math.cos(a), r_rotor * math.sin(a))))
            ri.append(bm.verts.new(pt(x_rot_in, r_rotor * math.cos(a), r_rotor * math.sin(a))))
        for i in range(rot_segs):
            ni = (i + 1) % rot_segs
            f = bm.faces.new((ri[i], ri[ni], ro[ni], ro[i]))
            f.material_index = 2
            f.smooth = True
        bm.faces.new(ro if out_sign > 0 else list(reversed(ro))).material_index = 2
        bm.faces.new(ri if out_sign < 0 else list(reversed(ri))).material_index = 3

        obj = create_mesh_obj(name, bm, mat=None, smooth=True)
        obj.data.materials.append(mat_tire)    # 0
        obj.data.materials.append(mat_alloy)   # 1
        obj.data.materials.append(mat_chrome)  # 2
        obj.data.materials.append(mat_trim)    # 3
        obj.location = pt(wx, wy, wz)
        return obj

    create_wheel("Wheel_FL", +X_WHEEL_F, WHEEL_Y, Z_FRONT, W_TIRE_F, +1.0)
    create_wheel("Wheel_FR", -X_WHEEL_F, WHEEL_Y, Z_FRONT, W_TIRE_F, -1.0)
    create_wheel("Wheel_RL", +X_WHEEL_R, WHEEL_Y, Z_REAR,  W_TIRE_R, +1.0)
    create_wheel("Wheel_RR", -X_WHEEL_R, WHEEL_Y, Z_REAR,  W_TIRE_R, -1.0)

    # Export Supra GLB
    os.makedirs(MODELS_DIR, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=SUPRA_GLB,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_materials="EXPORT",
    )
    print(f"[build_cars] Exported {SUPRA_GLB}")


# =============================================================================
# 2. RENDER 2-ANGLE STUDIO PREVIEW OF SUPRA A80 (Cycles CPU)
# =============================================================================
def render_supra_preview():
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 20
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 960
    scene.render.resolution_y = 540
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "Filmic"
    scene.view_settings.look = "Medium High Contrast"
    scene.view_settings.exposure = -0.35

    # Crisp daylight sky dome (balanced strength so glossy jet black paint looks deep & mirror-like!)
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    wn = world.node_tree.nodes
    wl = world.node_tree.links
    wn.clear()

    w_out = wn.new("ShaderNodeOutputWorld")
    w_bg = wn.new("ShaderNodeBackground")
    w_sky = wn.new("ShaderNodeTexSky")
    w_sky.sky_type = "NISHITA"
    w_sky.sun_elevation = math.radians(24)
    w_sky.sun_rotation = math.radians(55)
    w_sky.sun_intensity = 0.65
    w_bg.inputs["Strength"].default_value = 0.28
    wl.new(w_sky.outputs["Color"], w_bg.inputs["Color"])
    wl.new(w_bg.outputs["Background"], w_out.inputs["Surface"])

    # Clean matte asphalt-slate studio floor at Y = 0
    bm_fl = bmesh.new()
    bmesh.ops.create_grid(bm_fl, x_segments=1, y_segments=1, size=36.0)
    mat_fl = make_material("StudioAsphalt", base_color=(0.14, 0.15, 0.17, 1.0), roughness=0.55)
    create_mesh_obj("PreviewFloor", bm_fl, mat=mat_fl, smooth=False)

    # Crisp studio reflection strips to accentuate sculpted fenders & fastback curves
    def add_area_light(name, loc_3js, target_3js, energy, sx, sy):
        ldata = bpy.data.lights.new(name, type="AREA")
        ldata.energy = energy
        ldata.shape = "RECTANGLE"
        ldata.size = sx
        ldata.size_y = sy
        lobj = bpy.data.objects.new(name, ldata)
        link_object(lobj)
        lobj.location = pt(*loc_3js)
        lobj.rotation_euler = (pt(*target_3js) - lobj.location).to_track_quat("-Z", "Y").to_euler()
        return lobj

    add_area_light("OverheadStrip", (0.0, 4.6, 0.0), (0.0, 0.6, 0.0), 220.0, 5.5, 1.2)
    add_area_light("SideRimL", (4.8, 1.9, -1.2), (0.0, 0.6, 0.0), 150.0, 4.5, 0.9)
    add_area_light("SideRimR", (-4.8, 1.9, 1.2), (0.0, 0.6, 0.0), 150.0, 4.5, 0.9)
    add_area_light("RearHighlight", (0.0, 1.5, -5.5), (0.0, 0.65, -1.8), 65.0, 2.8, 0.8)

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = 50.0
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    link_object(cam_obj)
    scene.camera = cam_obj

    def shoot(out_path, cam_3js, target_3js):
        cam_obj.location = pt(*cam_3js)
        cam_obj.rotation_euler = (pt(*target_3js) - cam_obj.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = out_path
        bpy.ops.render.render(write_still=True)

    os.makedirs(PREVIEW_DIR, exist_ok=True)
    rear_png = os.path.join(PREVIEW_DIR, "_rear34.png")
    front_png = os.path.join(PREVIEW_DIR, "_front34.png")

    # Angle 1: Rear 3/4 view (full car + wing + all 4 smoked round taillights + dual exhausts!)
    shoot(rear_png, cam_3js=(3.85, 1.65, -5.85), target_3js=(0.0, 0.70, -0.35))
    # Angle 2: Front 3/4 view (full car + sculpted nose + flush headlights + intercooler + fastback!)
    shoot(front_png, cam_3js=(-3.85, 1.55, 5.40), target_3js=(0.0, 0.64, 0.05))

    img_r = bpy.data.images.load(rear_png)
    img_f = bpy.data.images.load(front_png)
    w, h = img_r.size[0], img_r.size[1]
    px_r = list(img_r.pixels[:])
    px_f = list(img_f.pixels[:])

    combined = bpy.data.images.new("CarPreviewCombined", width=w * 2, height=h, alpha=True)
    out_px = [0.0] * (w * 2 * h * 4)
    row_in = w * 4
    row_out = w * 2 * 4
    for y in range(h):
        so = y * row_in
        do = y * row_out
        out_px[do : do + row_in] = px_r[so : so + row_in]
        out_px[do + row_in : do + row_out] = px_f[so : so + row_in]

    combined.pixels.foreach_set(out_px)
    combined.filepath_raw = PREVIEW_PNG
    combined.file_format = "PNG"
    combined.save()

    for p in (rear_png, front_png):
        if os.path.exists(p):
            os.remove(p)

    print(f"[build_cars] Rendered 2-angle preview to {PREVIEW_PNG}")


# =============================================================================
# 3. BUILD TRAFFIC CAR (Lightweight ~2.0k-2.6k tris, tintable TrafficBodyPaint)
# =============================================================================
def build_traffic_car():
    clear_scene()

    # Pure white base color so Three.js can multiply/tint into any vivid color!
    mat_paint = make_material(
        "TrafficBodyPaint",
        base_color=(1.0, 1.0, 1.0, 1.0),
        metallic=0.25,
        roughness=0.14,
        coat_weight=0.85,
        coat_roughness=0.05,
    )
    mat_glass = make_material(
        "TrafficGlass",
        base_color=(0.04, 0.05, 0.08, 1.0),
        metallic=0.15,
        roughness=0.06,
        coat_weight=0.9,
        coat_roughness=0.03,
    )
    mat_trim = make_material(
        "TrafficDarkTrim",
        base_color=(0.04, 0.04, 0.045, 1.0),
        metallic=0.05,
        roughness=0.58,
    )
    mat_headlight = make_material(
        "TrafficHeadLight",
        base_color=(0.90, 0.94, 1.0, 1.0),
        metallic=0.15,
        roughness=0.08,
        emission_color=(0.9, 0.95, 1.0, 1.0),
        emission_strength=0.35,
    )
    mat_taillight = make_material(
        "TrafficTailLight",
        base_color=(0.55, 0.03, 0.03, 1.0),
        metallic=0.05,
        roughness=0.12,
        emission_color=(0.75, 0.04, 0.03, 1.0),
        emission_strength=0.65,
    )
    mat_tire = make_material(
        "TrafficTire",
        base_color=(0.04, 0.04, 0.045, 1.0),
        metallic=0.0,
        roughness=0.80,
    )
    mat_rim = make_material(
        "TrafficRim",
        base_color=(0.62, 0.64, 0.68, 1.0),
        metallic=0.85,
        roughness=0.25,
    )

    W_R = 0.315
    W_Y = 0.315
    Z_F = 1.28
    Z_R = -1.26
    X_W = 0.77

    def t_station(z, w, y_fl, y_rk, y_mid, y_belt, y_top, z_mid_off=0.0, z_top_off=0.0):
        return [
            (0.0, y_fl, z),
            (w * 0.76, y_fl + 0.01, z),
            (w * 0.94, y_rk, z + z_mid_off * 0.4),
            (w,        y_mid, z + z_mid_off),
            (w * 0.96, y_belt - 0.07, z + z_mid_off * 0.4 + z_top_off * 0.5),
            (w * 0.89, y_belt, z + z_top_off * 0.85),
            (w * 0.48, y_top - 0.01, z + z_top_off * 0.95),
            (0.0,      y_top, z + z_top_off),
        ]

    t_body_stations = [
        t_station(2.14, 0.62, 0.19, 0.23, 0.42, 0.56, 0.58, z_mid_off=+0.03, z_top_off=-0.07),
        t_station(1.94, 0.85, 0.16, 0.19, 0.48, 0.67, 0.69, z_mid_off=+0.01, z_top_off=-0.02),
        t_station(1.30, 0.90, 0.16, 0.19, 0.54, 0.76, 0.78),
        t_station(0.68, 0.88, 0.16, 0.18, 0.55, 0.81, 0.82),
        t_station(0.00, 0.88, 0.16, 0.18, 0.56, 0.83, 0.84),
        t_station(-0.72, 0.90, 0.16, 0.19, 0.58, 0.86, 0.86),
        t_station(-1.30, 0.91, 0.17, 0.20, 0.59, 0.88, 0.88),
        t_station(-1.88, 0.86, 0.20, 0.24, 0.57, 0.86, 0.87),
        t_station(-2.14, 0.64, 0.24, 0.29, 0.53, 0.78, 0.80, z_mid_off=-0.03, z_top_off=+0.02),
    ]

    bm_tb = bmesh.new()
    loft_symmetric_shell(
        bm_tb, t_body_stations, cap_front=True, cap_rear=True,
        mat_idx_fn=lambda s, k: 1 if k == 0 else 0,
    )
    obj_tb = create_mesh_obj("Traffic_Body", bm_tb, mat=None, smooth=True)
    obj_tb.data.materials.append(mat_paint)  # 0 (TrafficBodyPaint)
    obj_tb.data.materials.append(mat_trim)   # 1
    sub = obj_tb.modifiers.new("Subsurf", "SUBSURF")
    sub.levels = 1
    sub.render_levels = 1
    apply_modifiers(obj_tb)

    def tc_station(zb, zt, wb, wr, yb, yr):
        return [
            (0.0, yb - 0.02, zb),
            (wb, yb, zb),
            (wb * 0.72 + wr * 0.28, yb + (yr - yb) * 0.52, zb * 0.5 + zt * 0.5),
            (wr, yr - 0.015, zt),
            (wr * 0.5, yr, zt),
            (0.0, yr + 0.01, zt),
        ]

    tc_stations = [
        tc_station(0.68, 0.62, 0.74, 0.58, 0.79, 0.83),
        tc_station(0.28, 0.02, 0.77, 0.59, 0.81, 1.25),
        tc_station(-0.42, -0.62, 0.77, 0.58, 0.83, 1.27),
        tc_station(-1.12, -1.24, 0.75, 0.54, 0.85, 1.12),
        tc_station(-1.66, -1.68, 0.68, 0.48, 0.85, 0.89),
    ]
    bm_tc = bmesh.new()

    def tc_mat_fn(s, k):
        if k == 0:
            return 2
        if k >= 3 and s == 1:
            return 1  # TrafficBodyPaint roof
        return 0      # TrafficGlass

    loft_symmetric_shell(bm_tc, tc_stations, cap_front=True, cap_rear=True, mat_idx_fn=tc_mat_fn)
    obj_tc = create_mesh_obj("Traffic_Greenhouse", bm_tc, mat=None, smooth=True)
    obj_tc.data.materials.append(mat_glass)  # 0
    obj_tc.data.materials.append(mat_paint)  # 1
    obj_tc.data.materials.append(mat_trim)   # 2
    sub_c = obj_tc.modifiers.new("Subsurf", "SUBSURF")
    sub_c.levels = 1
    sub_c.render_levels = 1
    apply_modifiers(obj_tc)

    bm_td = bmesh.new()
    add_box_bmesh(bm_td, 0.0, 0.34, 2.11, 0.88, 0.14, 0.06, mat_idx=0)
    add_box_bmesh(bm_td, 0.0, 0.25, -2.11, 1.10, 0.12, 0.08, mat_idx=0)
    for s in (1.0, -1.0):
        add_box_bmesh(bm_td, s * 0.60, 0.57, 2.00, 0.26, 0.08, 0.11, rot_y=s * 0.30, rot_x=0.22, mat_idx=1)
        add_box_bmesh(bm_td, s * 0.54, 0.67, -2.08, 0.36, 0.095, 0.07, rot_y=-s * 0.18, mat_idx=2)
        add_box_bmesh(bm_td, s * 0.89, 0.86, 0.42, 0.11, 0.065, 0.07, mat_idx=0)
    obj_td = create_mesh_obj("Traffic_Details", bm_td, mat=None, smooth=False)
    obj_td.data.materials.append(mat_trim)       # 0
    obj_td.data.materials.append(mat_headlight)  # 1
    obj_td.data.materials.append(mat_taillight)  # 2

    def add_traffic_wheel(name, wx, wy, wz, out_sign):
        bm = bmesh.new()
        segs = 18
        hw = 0.115
        r_t = W_R
        r_r = 0.210
        prof = [
            (-out_sign * hw, r_r),
            (-out_sign * hw, r_t - 0.015),
            (-out_sign * (hw - 0.02), r_t),
            (out_sign * (hw - 0.02), r_t),
            (out_sign * hw, r_t - 0.015),
            (out_sign * hw, r_r),
        ]
        if out_sign < 0:
            prof = list(reversed(prof))
        rings = []
        for lx, rr in prof:
            rings.append([
                bm.verts.new(pt(lx, rr * math.cos(2 * math.pi * i / segs), rr * math.sin(2 * math.pi * i / segs)))
                for i in range(segs)
            ])
        for p in range(len(rings) - 1):
            r0, r1 = rings[p], rings[p + 1]
            for i in range(segs):
                ni = (i + 1) % segs
                f = bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
                f.material_index = 0
                f.smooth = True
        rim_out = [
            bm.verts.new(pt(out_sign * (hw - 0.018), r_r * math.cos(2 * math.pi * i / segs), r_r * math.sin(2 * math.pi * i / segs)))
            for i in range(segs)
        ]
        rim_in = [
            bm.verts.new(pt(-out_sign * hw, r_r * math.cos(2 * math.pi * i / segs), r_r * math.sin(2 * math.pi * i / segs)))
            for i in range(segs)
        ]
        outer_bead = rings[-1] if out_sign > 0 else rings[0]
        for i in range(segs):
            ni = (i + 1) % segs
            f = bm.faces.new((outer_bead[i], outer_bead[ni], rim_out[ni], rim_out[i]))
            f.material_index = 1
            f.smooth = True
        bm.faces.new(rim_out if out_sign > 0 else list(reversed(rim_out))).material_index = 1
        bm.faces.new(rim_in if out_sign < 0 else list(reversed(rim_in))).material_index = 0

        obj = create_mesh_obj(name, bm, mat=None, smooth=True)
        obj.data.materials.append(mat_tire)  # 0
        obj.data.materials.append(mat_rim)   # 1
        obj.location = pt(wx, wy, wz)
        return obj

    add_traffic_wheel("TrafficWheel_FL", +X_W, W_Y, Z_F, +1.0)
    add_traffic_wheel("TrafficWheel_FR", -X_W, W_Y, Z_F, -1.0)
    add_traffic_wheel("TrafficWheel_RL", +X_W, W_Y, Z_R, +1.0)
    add_traffic_wheel("TrafficWheel_RR", -X_W, W_Y, Z_R, -1.0)

    bpy.ops.export_scene.gltf(
        filepath=TRAFFIC_GLB,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_normals=True,
        export_materials="EXPORT",
    )
    print(f"[build_cars] Exported {TRAFFIC_GLB}")


# =============================================================================
# 4. GLB BINARY VERIFICATION (Three.js Y-up world bounding box, tris, nodes, mats)
# =============================================================================
def inspect_glb(path: str):
    size_bytes = os.path.getsize(path)
    with open(path, "rb") as f:
        magic, version, total_len = struct.unpack("<4sII", f.read(12))
        assert magic == b"glTF", f"Not a GLB file: {path}"
        chunk_len, chunk_type = struct.unpack("<I4s", f.read(8))
        assert chunk_type == b"JSON"
        gltf = json.loads(f.read(chunk_len).decode("utf-8"))

    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    accessors = gltf.get("accessors", [])
    materials = [m.get("name", "<unnamed>") for m in gltf.get("materials", [])]

    total_tris = 0
    g_min = [1e9, 1e9, 1e9]
    g_max = [-1e9, -1e9, -1e9]
    node_info = []

    def visit(idx, parent_t=(0.0, 0.0, 0.0)):
        nonlocal total_tris
        nd = nodes[idx]
        t = nd.get("translation", [0.0, 0.0, 0.0])
        wpos = (parent_t[0] + t[0], parent_t[1] + t[1], parent_t[2] + t[2])
        m_idx = nd.get("mesh")
        if m_idx is not None:
            mesh = meshes[m_idx]
            mesh_tris = 0
            n_min = [1e9, 1e9, 1e9]
            n_max = [-1e9, -1e9, -1e9]
            for prim in mesh.get("primitives", []):
                if "indices" in prim:
                    mesh_tris += accessors[prim["indices"]]["count"] // 3
                else:
                    mesh_tris += accessors[prim["attributes"]["POSITION"]]["count"] // 3
                pos_acc = accessors[prim["attributes"]["POSITION"]]
                pmin, pmax = pos_acc["min"], pos_acc["max"]
                for a in range(3):
                    lo = pmin[a] + wpos[a]
                    hi = pmax[a] + wpos[a]
                    n_min[a] = min(n_min[a], lo)
                    n_max[a] = max(n_max[a], hi)
                    g_min[a] = min(g_min[a], lo)
                    g_max[a] = max(g_max[a], hi)
            total_tris += mesh_tris
            node_info.append((nd.get("name", "<unnamed>"), wpos, mesh_tris, n_min, n_max))
        for ch in nd.get("children", []):
            visit(ch, wpos)

    scene_idx = gltf.get("scene", 0)
    for root_idx in gltf["scenes"][scene_idx].get("nodes", []):
        visit(root_idx)

    print("=" * 72)
    print(f"GLB REPORT: {path}")
    print(f"  File size : {size_bytes:,} bytes ({size_bytes / 1024:.1f} KB)")
    print(f"  Triangles : {total_tris:,}")
    print(f"  Materials : {materials}")
    print("  World BBox (Three.js +X left, +Y up, +Z fwd):")
    print(f"    X: [{g_min[0]:+.4f}, {g_max[0]:+.4f}]  (width  = {g_max[0] - g_min[0]:.3f} m)")
    print(f"    Y: [{g_min[1]:+.4f}, {g_max[1]:+.4f}]  (height = {g_max[1] - g_min[1]:.3f} m)")
    print(f"    Z: [{g_min[2]:+.4f}, {g_max[2]:+.4f}]  (length = {g_max[2] - g_min[2]:.3f} m)")
    print("  Nodes:")
    for name, wpos, tris, nmin, nmax in node_info:
        print(
            f"    - {name:24s} origin=({wpos[0]:+.3f}, {wpos[1]:+.3f}, {wpos[2]:+.3f})  "
            f"tris={tris:5d}  Y=[{nmin[1]:+.3f},{nmax[1]:+.3f}] Z=[{nmin[2]:+.3f},{nmax[2]:+.3f}]"
        )
    print("=" * 72)


def main():
    build_supra_a80()
    render_supra_preview()
    build_traffic_car()
    inspect_glb(SUPRA_GLB)
    inspect_glb(TRAFFIC_GLB)


if __name__ == "__main__":
    main()
