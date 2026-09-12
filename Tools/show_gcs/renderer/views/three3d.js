// views/three3d - the 三维 viewMode: the show frame drawn with three.js so the
// height layers of a choreography are visible (the 2D view collapses design
// points that share x/y onto each other).  Read-only: origin drag, auto-align
// and the dance-theta dial stay in the 二维 view.
//
// The scene keeps the project's C_g frame (x=east, y=north, z=up) and moves
// three's up vector to +z instead of swapping axes - one frame in the whole
// project (fleet/geo.js), and all the maths stays in the unit-tested
// three_math.js.
//
// Rendering is on demand (renderSoon): no permanent rAF loop, so an idle
// ground station does not burn CPU and the UI regression gate stays
// deterministic.
import * as THREE from '../vendor/three/three.module.js';
import { OrbitControls } from '../vendor/three/addons/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject }
    from '../vendor/three/addons/CSS2DRenderer.js';
import { state, actions } from '../core/state.js';
import * as datum from '../core/datum.js';
import { getVar, onThemeChange } from '../core/theme.js';
import { toggle as togglePlacementLayer } from '../core/placement.js';
import { registerViewBar } from '../core/viewbar.js';
import { alertColor } from './points.js';
import * as vehicle from '../panels/vehicle.js';
import { gridStepM, designToScene, originAmslKnown, horizontalDeviationM,
    verticalDeviationM, altScaleText, cameraPresets, sphericalToPosition,
    fitBounds, ndcToScreen, pickRadiusWorld, vehicleAltM,
    impliedSiteAmsl } from './three_math.js';

const canvas = document.getElementById('three');
const labelHost = document.getElementById('three-labels');
const FOV = 50;
const PICK_PX = 9;              // hit radius in css px
const MAX_FLEET = 2048;         // Points slots (parked far away when unused)
const MAX_DESIGN = 2048;
const MAX_ALERT = 512;          // shaped markers for the interesting subset
const PARKED_M = 1e6;           // where unused Points slots sit
const GRID_CELLS = 40;

let renderer = null;
let labelRenderer = null;
let scene = null;
let camera = null;
let controls = null;
let mounted = false;
let glStatus = 'ok';            // 'ok' | 'no-webgl' | 'no-vendor'
let rafPending = false;
let hoverSysid = null;
let fleetPoints = null;
let designMesh = null;
let lineMesh = null;
let alertMeshes = [];           // one InstancedMesh per shape
let pickOrder = [];             // Points vertex slot -> sysid
let labelObjs = new Map();      // sysid -> CSS2DObject
let bar = null;
let unregisterBar = null;       // core/viewbar registration to undo in removeBar
let downAt = null;
let lastCounts = { fleet: 0, design: 0, lines: 0 };
let lastTruncated = false;      // draw() saw more vehicles than MAX_FLEET
let lastNoAlt = 0;              // positioned vehicles with no reported altitude
let _target = { x: 0, y: 0, z: 0 };
let _radius = 50;
// The theme tokens the scene has actually applied (the grid and the design
// material bake their colours, so a switch has to be observed, not just read).
// debugState() reports these, which is how the regression gate proves a light
// theme reached the live scene.
let themeState = { clear: null, grid: null, gridMajor: null, design: null };

// themeColors - the four tokens the scene bakes, read fresh.  The light themes
// declare their own grid/fade values (tokens.css, spec 3.9); a switch while 3D
// is active must re-skin the scene, not wait for a reload.
function themeColors() {
    return {
        clear: getVar('--fade3d') || '#0A0E13',
        grid: getVar('--grid3d') || '#1B2430',
        gridMajor: getVar('--grid3d-major') || '#26313F',
        design: getVar('--design3d') || getVar('--accent') || '#35C4F0',
    };
}

// A theme switch does not touch the store, and the scene renders on demand, so
// without this a switch could sit unapplied until the next snapshot or orbit.
onThemeChange(() => renderSoon());

// status - exposed on canvas.dataset.threeStatus too, so tools/ui_drive.js can
// assert the degradation path without reaching into module internals.
export function status() { return glStatus; }

// statusText - the direction an operator needs when 3D cannot run here.
export function statusText() {
    if (glStatus === 'no-webgl') {
        return '当前环境不支持 WebGL，三维视图不可用；请用带硬件加速的浏览器，'
            + '或给 Electron 加 --enable-unsafe-swiftshader';
    }
    if (glStatus === 'no-vendor') return 'three.js 资源加载失败，三维视图不可用';
    return '';
}

export function mount() {
    if (renderer) { mounted = true; ensureBar(); return glStatus; }
    let gl = null;
    try { gl = canvas.getContext('webgl2'); } catch (e) { gl = null; }
    if (!gl) {
        glStatus = 'no-webgl';
        canvas.dataset.threeStatus = glStatus;
        return glStatus;
    }
    try {
        THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
        renderer = new THREE.WebGLRenderer({ canvas, context: gl,
            antialias: true });
        renderer.setClearColor(new THREE.Color(themeColors().clear), 1);
        scene = new THREE.Scene();
        camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 100000);
        camera.up.set(0, 0, 1);
        controls = new OrbitControls(camera, canvas);
        controls.enableDamping = false;      // on-demand rendering
        controls.screenSpacePanning = true;
        controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE,
            MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
        controls.addEventListener('change', renderSoon);
        // right-drag pans (OrbitControls); a right-click on an aircraft opens
        // the same menu the 二维 view opens (onContextMenu)
        canvas.addEventListener('contextmenu', onContextMenu);
        labelRenderer = new CSS2DRenderer({ element: labelHost });
        buildScene();
        canvas.addEventListener('mousedown', onDown);
        canvas.addEventListener('click', onClick);
        canvas.addEventListener('mousemove', onMove);
        canvas.addEventListener('mouseleave', onLeaveCanvas);
        mounted = true;
    } catch (e) {
        // The operator only gets the generic statusText(); log the cause so a
        // genuine vendor/SDK breakage stays diagnosable from the console.
        console.error('three3d: vendor init failed', e);
        glStatus = 'no-vendor';
    }
    if (glStatus === 'ok') ensureBar();
    canvas.dataset.threeStatus = glStatus;
    return glStatus;
}

// unmount - keep the GL context (recreating it on every view switch is
// wasteful and re-allocates GPU buffers); just stop drawing and drop the bar.
export function unmount() {
    mounted = false;
    removeBar();
}

export function resize() {
    if (glStatus !== 'ok' || !renderer) return;
    // A hidden canvas measures 0x0; setSize would then write inline width/
    // height styles that override the stylesheet and leave a tiny blank-looking
    // canvas.  Skip the whole measurement and let a later resize() (after the
    // view is un-hidden) do it.
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (labelRenderer) labelRenderer.setSize(w, h);
    updateGrid();
    renderSoon();
}

// updateScale - the ONE scale readout for this view, bottom-left, in the same
// wording as the 2D view's (no second readout anywhere else in the chrome).
function updateScale() {
    const el = document.getElementById('three-scale');
    if (!el) return;
    const visible = glStatus === 'ok' && state.view === 'three3d';
    el.classList.toggle('hidden', !visible);
    if (!visible) return;
    const dist = camera.position.distanceTo(controls.target);
    const spanM = 2 * Math.tan(FOV * Math.PI / 360) * dist;
    const mpp = spanM / (canvas.clientHeight || 800);
    // Print the step the GRID was actually built with (scene._gridStep), not a
    // freshly derived one: after a wheel zoom the two could disagree, which is
    // the same readout-vs-screen contradiction this readout exists to avoid.
    const step = scene._gridStep || gridStepM(mpp);
    el.textContent = `1 像素 ≈ ${mpp.toFixed(2)} m · 网格 ≈ `
        + `${altScaleText(step)}`;
}

export function onEnter() {
    if (mount() !== 'ok') { showStatusNote(); return; }
    // The CSS2D host ships with class="hidden" and NOTHING else un-hides it
    // (mount() only hands it to CSS2DRenderer).  Without this line the label
    // objects exist in the scene while their whole layer stays display:none, so
    // the spec's labelled subset is invisible - found by Task 10's screenshot
    // probe and fixed here.
    labelHost.classList.remove('hidden');
    ensureBar();
    resize();
    fitView();
}

// showStatusNote - the 三维 view can fail before a single frame is drawn (no
// WebGL2 on this machine), and draw() returns early exactly then, so the
// message cannot live inside draw().
function showStatusNote() {
    const el = document.getElementById('three-note');
    if (!el) return;
    el.dataset.datum = 'unavailable';
    el.textContent = statusText();
    el.classList.remove('hidden');
}

// onLeave - drop the toolbar AND both DOM readouts.  They live outside the
// canvas registry, so nothing else hides them, and a stale HUD would sit on top
// of the 2D view's own scale readout at the same corner - breaking the project's
// "one scale readout" rule (app.js) and spec 3.6.
export function onLeave() {
    removeBar();
    for (const id of ['three-note', 'three-scale', 'three-labels']) {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    }
}

// fitView - frame the fleet plus the design points.
export function fitView() {
    const b = fitBounds(scenePoints())
        || { center: { x: 0, y: 0, z: 0 }, radiusM: 50 };
    _target = b.center;
    setPreset('iso45', b.radiusM);
}

// setPreset - move the camera to a preset for the given fleet radius.
export function setPreset(name, radiusM) {
    if (glStatus !== 'ok' || !camera) return;
    const r = Number(radiusM) > 0 ? Number(radiusM) : _radius;
    _radius = r;
    const p = cameraPresets(r)[name];
    if (!p) return;
    const pos = sphericalToPosition(_target, p.azDeg, p.elDeg, p.distM);
    camera.position.set(pos.x, pos.y, pos.z);
    controls.target.set(_target.x, _target.y, _target.z);
    controls.update();
    updateGrid();
    renderSoon();
}

// debugState - camera + scene facts for the UI regression gate.  Azimuth is
// measured the same way three_math.sphericalToPosition builds the position
// (0 = looking from the south), NOT three's Y-up Spherical helper: this scene
// is z-up.
export function debugState() {
    const out = { azDeg: 0, elDeg: 0, distM: 0,
        target: { x: 0, y: 0, z: 0 }, counts: lastCounts,
        truncated: lastTruncated, noAlt: lastNoAlt, theme: { ...themeState },
        datum: datumState() };
    if (!camera || !controls) return out;
    const off = new THREE.Vector3().subVectors(camera.position, controls.target);
    const dist = off.length() || 1;
    out.distM = dist;
    out.elDeg = Math.asin(off.z / dist) * 180 / Math.PI;
    out.azDeg = Math.atan2(off.x, -off.y) * 180 / Math.PI;
    out.target = { x: controls.target.x, y: controls.target.y,
        z: controls.target.z };
    return out;
}

export function _debug() {
    return { renderer, scene, camera, controls, status: glStatus, mounted };
}

function glReady() { return glStatus === 'ok' && mounted && renderer; }

// ---- scene layers ------------------------------------------------- //

function buildScene() {
    updateGrid(true);

    // Fleet: camera-facing points, one draw call, constant pixel size.  A
    // ground-plane quad would turn edge-on as soon as the operator orbits to a
    // side view, which is exactly the view the height layers are read from.
    const fgeo = new THREE.BufferGeometry();
    const pos = new Float32Array(MAX_FLEET * 3);
    const col = new Float32Array(MAX_FLEET * 3);
    for (let i = 0; i < MAX_FLEET; i++) pos[i * 3 + 1] = PARKED_M;
    fgeo.setAttribute('position',
        new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    fgeo.setAttribute('color',
        new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    fleetPoints = new THREE.Points(fgeo, new THREE.PointsMaterial({
        size: 9, sizeAttenuation: false, vertexColors: true }));
    fleetPoints.frustumCulled = false;
    scene.add(fleetPoints);

    // Shape double-encoding for the subset that has to stand out: one
    // InstancedMesh per alert shape, drawn on top of the points.
    alertMeshes = ['circle', 'diamond', 'square'].map((shape) => {
        const geo = shape === 'circle' ? new THREE.CircleGeometry(0.5, 16)
            : shape === 'diamond' ? new THREE.CircleGeometry(0.5, 4)
                : new THREE.PlaneGeometry(0.9, 0.9);
        const mesh = new THREE.InstancedMesh(geo,
            new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), MAX_ALERT);
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.userData.shape = shape;
        scene.add(mesh);
        return mesh;
    });

    // Design points: accent-coloured diamonds, scaled with the scene so a
    // 500 m show does not draw invisible 1 m markers.
    designMesh = new THREE.InstancedMesh(new THREE.CircleGeometry(0.5, 4),
        new THREE.MeshBasicMaterial({ side: THREE.DoubleSide,
            color: new THREE.Color(getVar('--design3d')
                || getVar('--accent') || '#35C4F0') }), MAX_DESIGN);
    designMesh.count = 0;
    designMesh.frustumCulled = false;
    scene.add(designMesh);

    // One dynamic line buffer for both line kinds (match lines and the 3D gap
    // to the design point); preallocated, drawn by range.
    const lgeo = new THREE.BufferGeometry();
    lgeo.setAttribute('position', new THREE.BufferAttribute(
        new Float32Array(MAX_DESIGN * 2 * 3), 3)
        .setUsage(THREE.DynamicDrawUsage));
    lgeo.setAttribute('color', new THREE.BufferAttribute(
        new Float32Array(MAX_DESIGN * 2 * 3), 3)
        .setUsage(THREE.DynamicDrawUsage));
    lgeo.setDrawRange(0, 0);
    lineMesh = new THREE.LineSegments(lgeo, new THREE.LineBasicMaterial({
        vertexColors: true }));
    lineMesh.frustumCulled = false;
    scene.add(lineMesh);
}

// updateGrid - rebuild the ground grid only when its step or its plane changes.
// The step comes from the same ladder the 2D view uses (three_math.gridStepM,
// locked to plane2d.gridStep by test/renderer_three.test.js).  The plane is the
// ground the rest of the view already resolved: datumForScene(), the anchor
// scenePoints() and draw() put the design layer on.  A GridHelper left at the
// origin sits at z=0 - hundreds of metres below a fleet framed at its datum, so
// in 俯视 only a patch of it is inside the frustum (and raising the camera, which
// only steps the ladder up, brings more of it into view).  The anchor is part of
// the cache key: a datum that becomes known/derived, or a fleet that moves, has
// to move the grid with it.
function updateGrid(force = false) {
    if (!scene) return;
    let step = 50;
    if (camera && controls) {
        const dist = camera.position.distanceTo(controls.target);
        const spanM = 2 * Math.tan(FOV * Math.PI / 360) * dist;
        const mpp = spanM / (canvas.clientHeight || 800);
        step = gridStepM(mpp);
    }
    // No ground known (no datum and no altitude reported) leaves the only
    // honest plane there is: the origin the fleet has not been placed on yet.
    const ground = datumForScene();
    const groundZ = Number.isFinite(ground) ? ground : 0;
    if (!force && scene._gridStep === step && scene._gridZ === groundZ) return;
    scene._gridStep = step;
    scene._gridZ = groundZ;
    if (scene._grid) {
        scene.remove(scene._grid);
        scene._grid.geometry.dispose();
        scene._grid.material.dispose();
    }
    const grid = new THREE.GridHelper(step * GRID_CELLS, GRID_CELLS,
        new THREE.Color(getVar('--grid3d-major') || '#26313F'),
        new THREE.Color(getVar('--grid3d') || '#1B2430'));
    grid.rotation.x = Math.PI / 2;   // GridHelper is XZ; our ground is XY
    grid.position.z = groundZ;
    grid.material.transparent = true;
    grid.material.opacity = 0.8;
    grid.renderOrder = -1;
    scene.add(grid);
    scene._grid = grid;
}

function vehicles() {
    return state.vehicles.filter((v) => typeof v.x === 'number');
}

// drawableVehicles - the subset the 3D scene may place, i.e. those that have
// reported an altitude.  `vehicles()` minus this set is `noAlt` (see draw()),
// reported instead of silently omitted.
function drawableVehicles() {
    return vehicles().filter((v) => zOf(v) !== null);
}

// designPoints - the loaded show set's per-file design positions (design
// frame metres, z up when the file carried it).
function designPoints() {
    const lib = state.showlib;
    if (!lib || !Array.isArray(lib.files)) return [];
    return lib.files.map((f) => f.designed).filter(Boolean);
}

// derivedSiteAmsl - the fallback datum when the firmware has none set: the
// elevation the fleet's own altitude reports imply (see impliedSiteAmsl).
// Display only - this value is never written back to an aircraft.
function derivedSiteAmsl() {
    const out = impliedSiteAmsl(state.vehicles.map((v) => ({
        alt: typeof v.alt === 'number' ? v.alt : NaN,
        relAlt: typeof v.relAlt === 'number' ? v.relAlt : NaN,
    })));
    return out ? out.amsl : null;
}

// fleetOriginAmsl - the firmware's fleet-wide datum, and nothing else: non-null
// only while SHOW_ORIGIN_AMSL is set AND the fleet agrees on it.  A datum the
// vehicles disagree on is deliberately NOT replaced by the derivation: an
// operator has a parameter to fix there, and covering it with a computed value
// would hide that from them (see datumState).  Deciding what stands in for a
// missing datum is datumForScene()'s job alone, so this helper carries no
// fallback of its own and returns null for every state without a usable
// firmware datum.
function fleetOriginAmsl() {
    const d = state.showDatum;
    if (d && originAmslKnown(d.amsl) && d.consistent !== false) return d.amsl;
    return null;
}

function datumState() {
    const d = state.showDatum;
    if (d && originAmslKnown(d.amsl)) {
        return d.consistent === false ? 'inconsistent' : 'known';
    }
    return derivedSiteAmsl() === null ? 'unknown' : 'derived';
}

// heightsComparable - true only while the height difference between an aircraft
// and its design point means something: a firmware datum, or one the fleet
// itself implies.  `unknown` and `inconsistent` must not draw it (see
// datumForScene and updateLines).
function heightsComparable() {
    const d = datumState();
    return d === 'known' || d === 'derived';
}

// fleetMedianAlt - the middle of the altitudes the fleet actually reported.
// The degraded datum states anchor the design layer here rather than on a
// datum: the markers land among the aircraft, the choreography's own height
// layers keep their shape, and nothing claims an absolute height.
function fleetMedianAlt() {
    const alts = drawableVehicles().map((v) => zOf(v)).sort((a, b) => a - b);
    if (!alts.length) return null;
    const mid = alts.length >> 1;
    return alts.length % 2 ? alts[mid] : (alts[mid - 1] + alts[mid]) / 2;
}

// datumForScene - the z the design layer is anchored to.  With a usable datum
// that is the datum itself (the two ends then share ONE real reference, which
// is the whole point of this resolution); in the degraded states it is the
// fleet's own median altitude, so the 3D picture can never show the two ends
// hundreds of metres apart on two different references.
function datumForScene() {
    if (!heightsComparable()) return fleetMedianAlt();
    // The one place the fallback is chosen: the firmware datum when the fleet
    // has one (known), otherwise the fleet's own derivation (derived).
    // fleetOriginAmsl() returns null for every state without a usable firmware
    // datum, `inconsistent` included.
    const firmware = fleetOriginAmsl();
    return firmware !== null ? firmware : derivedSiteAmsl();
}

function scenePoints() {
    const amsl = datumForScene();
    const pts = drawableVehicles().map((v) => ({ x: v.x, y: v.y, z: zOf(v) }));
    for (const d of designPoints()) pts.push(designToScene(d, amsl));
    return pts;
}

// zOf - the vehicle's reported AMSL altitude, or null when it has not reported
// one.  null (not 0) is the contract: "no altitude reported" is NOT "altitude
// 0", and drawing it at z=0 asserts a height the aircraft never gave - the
// same rule three_math.designToScene states for a missing datum.  A 0 here
// also made the placement line span from the ground to the design height,
// reading as a hundreds-of-metres deviation.
function zOf(v) {
    return vehicleAltM(v);
}

// draw - refresh the scene from the store and render one frame.  Returns the
// number of markers the view WOULD show, so app.js can drive #emptystate.
export function draw() {
    if (!glReady()) {
        // #emptystate means "no vehicle matches the filter", NOT "the GPU is
        // missing".  Returning 0 here put 没有匹配的无人机 on top of the
        // WebGL-unavailable note, contradicting the one message the operator
        // needs in that state; the note (showStatusNote) carries the reason.
        return vehicles().length + designPoints().length;
    }
    const positioned = vehicles();
    // Only vehicles that reported an altitude can be placed in a view whose
    // whole point is height: no altitude means no honest z, so they are not
    // drawn at all (and cast no placement line).  `noAlt` reports how many were
    // left out - silently omitting them would look like missing aircraft.
    const all = drawableVehicles();
    const noAlt = positioned.length - all.length;
    // The Points buffer has MAX_FLEET slots and setXYZ past the end is a silent
    // no-op on a typed array, so past the cap the extra vehicles must not be
    // counted, labelled or picked as if they were on screen.  debugState()
    // exposes the truncation instead.
    const truncated = all.length > MAX_FLEET;
    const fleet = truncated ? all.slice(0, MAX_FLEET) : all;
    // The design layer's anchor: the real datum in known/derived, the fleet's
    // own median altitude in unknown/inconsistent (datumForScene).
    const amsl = datumForScene();
    // A theme switch must reach the BAKED pieces too: GridHelper writes its two
    // colours into vertex colours and the design material bakes its colour, so
    // both are rebuilt/recoloured when the tokens change.  The clear colour is
    // re-read every frame below.
    const th = themeColors();
    if (th.clear !== themeState.clear || th.grid !== themeState.grid
        || th.gridMajor !== themeState.gridMajor) {
        themeState = { ...themeState, clear: th.clear, grid: th.grid,
            gridMajor: th.gridMajor };
        updateGrid(true);
    }
    if (th.design !== themeState.design) {
        themeState.design = th.design;
        designMesh.material.color.set(th.design);
    }
    const fog = new THREE.Color(th.clear);

    const pos = fleetPoints.geometry.getAttribute('position');
    const col = fleetPoints.geometry.getAttribute('color');
    pickOrder = [];
    fleet.forEach((v, i) => {
        pos.setXYZ(i, v.x, v.y, zOf(v));
        const c = new THREE.Color(state.selected === v.sysid
            || state.selectedSysids.has(v.sysid)
            ? (getVar('--accent') || '#35C4F0') : alertColor(v.alert));
        col.setXYZ(i, c.r, c.g, c.b);
        pickOrder[i] = v.sysid;
    });
    // Unused slots park far away instead of sitting at the origin: three's
    // Points raycast walks the whole attribute, so a (0,0,0) slot would be
    // selectable at the show origin.
    for (let i = fleet.length; i < MAX_FLEET; i++) pos.setXYZ(i, 0, PARKED_M, 0);
    pos.needsUpdate = true;
    col.needsUpdate = true;
    // three's Points raycast computes boundingSphere once and then caches it,
    // so the FIRST raycast decides the sphere forever: one that lands while
    // every slot is still parked caches r=0 at PARKED_M and hit() rejects every
    // later ray before it tests a single point, killing click-to-select.  Keep
    // the sphere in step with the writes above.
    fleetPoints.geometry.computeBoundingSphere();

    // shaped markers only for the subset that must stand out
    const shaped = { circle: [], diamond: [], square: [] };
    for (const v of fleet) {
        const interesting = state.selected === v.sysid
            || state.selectedSysids.has(v.sysid) || v.sysid === hoverSysid
            || (v.alert && v.alert !== 'none');
        if (!interesting) continue;
        const shape = v.alert === 'warn' ? 'diamond'
            : (v.alert === 'error' || v.alert === 'danger') ? 'square'
                : 'circle';
        shaped[shape].push(v);
    }
    const scale = Math.max(1.5, _radius / 40);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3(scale, scale, scale);
    alertMeshes.forEach((mesh) => {
        const list = shaped[mesh.userData.shape] || [];
        const n = Math.min(list.length, MAX_ALERT);
        for (let i = 0; i < n; i++) {
            m.compose(new THREE.Vector3(list[i].x, list[i].y, zOf(list[i])), q, s);
            mesh.setMatrixAt(i, m);
            mesh.setColorAt(i, new THREE.Color(
                state.selected === list[i].sysid
                || state.selectedSysids.has(list[i].sysid)
                    ? (getVar('--accent') || '#35C4F0')
                    : alertColor(list[i].alert)));
        }
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    });

    const designs = designPoints();
    const dscale = Math.max(1.5, _radius / 30);
    const ds = new THREE.Vector3(dscale, dscale, dscale);
    const dn = Math.min(designs.length, MAX_DESIGN);
    for (let i = 0; i < dn; i++) {
        const p = designToScene(designs[i], amsl);
        m.compose(new THREE.Vector3(p.x, p.y, p.z), q, ds);
        designMesh.setMatrixAt(i, m);
    }
    designMesh.count = dn;
    designMesh.instanceMatrix.needsUpdate = true;

    // keep the drawn grid (and therefore the scale readout) in step with the
    // camera: wheel zoom changes the distance without a resize or a preset
    updateGrid();
    const segs = updateLines(fleet, amsl);
    updateLabels(fleet);
    lastCounts = { fleet: fleet.length, design: dn, lines: segs };
    lastTruncated = truncated;
    lastNoAlt = noAlt;
    renderer.setClearColor(fog, 1);
    renderer.render(scene, camera);
    if (labelRenderer) labelRenderer.render(scene, camera);
    updateHud();
    updateScale();
    // A no-altitude vehicle still matches the filter, so it must keep
    // #emptystate hidden; count every positioned vehicle, not just the drawn
    // ones (the note carries the no-altitude count).
    return positioned.length + dn;
}

// updateLines - the placement layer, in three dimensions.  Each assigned pair
// gets ONE line from the aircraft to its design point, so the line itself is
// the 3D gap (horizontal offset plus height difference).  Its colour is decided
// by the horizontal deviation - the same criterion the 2D layer colours by -
// while the two deviations are reported as separate numbers by updateHud()
// (Task 8); they are deliberately never summed into one figure.
//
// The line is a HEIGHT claim as much as a positional one, so it is drawn only
// while the heights are comparable (heightsComparable): in the degraded datum
// states the design markers sit at the fleet's median altitude and no line is
// drawn at all, leaving the horizontal alignment to the markers themselves
// rather than asserting a vertical relationship the data does not support.
export function updateLines(fleet, amsl) {
    const geo = lineMesh.geometry;
    const pos = geo.getAttribute('position');
    const col = geo.getAttribute('color');
    const layer = state.showPlacementLayer;
    const plan = layer && layer.on && heightsComparable() ? layer.plan : null;
    let n = 0;
    const maxSeg = pos.count / 2;
    if (plan) {
        const thr = Number(plan.devThreshold) || 1;
        // Theme tokens, never literals (DESIGN.md rule 1).  Three tiers, matching
        // the 2D layer's colFor(), so both views read the same legend.
        const tier = (dev) => (dev > 2 * thr ? 'danger'
            : (dev > thr ? 'warn' : 'ok'));
        const tok = (name) => new THREE.Color(getVar('--' + name) || '#35C4F0');
        const OK = tok('ok');
        const WARN = tok('warn');
        const DANGER = tok('danger');
        for (const e of [...(plan.match || []), ...(plan.overDev || [])]) {
            if (n >= maxSeg) break;
            const v = fleet.find((x) => x.sysid === e.sysid);
            if (!v) continue;
            const dev = horizontalDeviationM(v,
                { x: e.siteEast, y: e.siteNorth });
            const c = tier(dev) === 'danger' ? DANGER
                : (tier(dev) === 'warn' ? WARN : OK);
            const p = designToScene({ x: e.siteEast, y: e.siteNorth,
                z: designZFor(e.file) }, amsl);
            pos.setXYZ(n * 2, v.x, v.y, zOf(v));
            pos.setXYZ(n * 2 + 1, p.x, p.y, p.z);
            col.setXYZ(n * 2, c.r, c.g, c.b);
            col.setXYZ(n * 2 + 1, c.r, c.g, c.b);
            n++;
        }
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    geo.setDrawRange(0, n * 2);
    geo.computeBoundingSphere();
    return n;
}

// designZFor - the design height the plan refers to.  The plan carries the file
// name, not the height, so the loaded set is where it is looked up.
function designZFor(file) {
    const lib = state.showlib;
    if (!lib || !Array.isArray(lib.files)) return 0;
    const hit = lib.files.find((f) => f.name === file);
    return hit && hit.designed && Number(hit.designed.z)
        ? Number(hit.designed.z) : 0;
}

// updateHud - three contracts in one line of HUD text.
//
// (1) 平面偏差 and 高度偏差 are reported as TWO numbers and never summed: a
//     3 m height mismatch behind a 0.2 m horizontal offset is a different
//     problem from a 3.2 m horizontal one, and a single number hides which one
//     the operator has to fix.
// (2) When no usable datum arrived the height comparison is NOT made at all,
//     and the operator is told why instead of reading a silently relative
//     picture.
// (3) An aircraft with no reported altitude is not drawn (see draw()); the
//     count goes here, so "not in the 3D picture" is not read as "not in the
//     show".
function updateHud() {
    const el = document.getElementById('three-note');
    if (!el) return;
    // Same view guard updateScale() has.  draw() can still run once after the
    // operator has switched away - renderSoon() queues a rAF from an orbit,
    // hover or preset, and a rAF callback is not ordered against the viewbar
    // click that follows - and without this the note would reappear over the
    // 2D view that onLeave() had just cleared.
    if (state.view !== 'three3d') return;
    const d = datumState();
    const amsl = fleetOriginAmsl();
    el.dataset.datum = d;
    const sel = state.vehicles.find((v) => v.sysid === state.selected);
    const plan = state.showPlacementLayer && state.showPlacementLayer.on
        ? state.showPlacementLayer.plan : null;
    const entry = sel && plan
        ? [...(plan.match || []), ...(plan.overDev || [])]
            .find((e) => e.sysid === sel.sysid)
        : null;
    let text = '';
    if (sel && entry && d === 'known') {
        const dh = horizontalDeviationM(sel,
            { x: entry.siteEast, y: entry.siteNorth });
        const dv = verticalDeviationM({ z: designZFor(entry.file) }, amsl,
            sel.alt);
        text = `平面偏差 ${dh.toFixed(2)} m · 高度偏差 `
            + (dv === null ? '未知' : `${dv >= 0 ? '+' : ''}${dv.toFixed(2)} m`);
    } else if (d === 'derived' && sel && entry) {
        // Same two numbers: derived means the two ends really do share one
        // reference, so the difference is a measurement, not a guess.  The
        // provenance is stated because the operator has to know the datum was
        // computed here and not configured on the aircraft.  The reference is
        // the derivation itself: datumState() has already said there is no
        // usable firmware datum (fleetOriginAmsl is null here).
        const dh = horizontalDeviationM(sel,
            { x: entry.siteEast, y: entry.siteNorth });
        const dv = verticalDeviationM({ z: designZFor(entry.file) },
            derivedSiteAmsl(), sel.alt);
        text = `平面偏差 ${dh.toFixed(2)} m · 高度偏差 `
            + (dv === null ? '未知' : `${dv >= 0 ? '+' : ''}${dv.toFixed(2)} m`)
            + '（基准由机队推算）';
    } else if (d !== 'known' && d !== 'derived' && designPoints().length > 0) {
        text = d === 'inconsistent'
            ? '高度基准各机不一致，未比较高度'
            : '未取到高度基准（SHOW_ORIGIN_AMSL），未比较高度';
    }
    if (lastNoAlt > 0) {
        const t = `${lastNoAlt} 架未报高度，未画入三维`;
        text = text ? `${text} · ${t}` : t;
    }
    el.classList.toggle('hidden', text === '');
    if (text) el.textContent = text;
}

// updateLabels - DOM labels only for the interesting subset: 1000 CSS2D nodes
// would cost more than the whole GL scene (same reasoning as the shaped
// markers above).
function updateLabels(fleet) {
    const want = new Map();
    for (const v of fleet) {
        const interesting = state.selected === v.sysid
            || state.selectedSysids.has(v.sysid)
            || (v.alert && v.alert !== 'none') || v.sysid === hoverSysid;
        if (interesting) want.set(v.sysid, v);
    }
    for (const [sysid, obj] of [...labelObjs]) {
        if (!want.has(sysid)) { scene.remove(obj); labelObjs.delete(sysid); }
    }
    for (const [sysid, v] of want) {
        let obj = labelObjs.get(sysid);
        if (!obj) {
            const el = document.createElement('div');
            el.className = 'lbl3d';
            obj = new CSS2DObject(el);
            labelObjs.set(sysid, obj);
        }
        obj.position.set(v.x, v.y, zOf(v) + _radius / 30);
        obj.element.textContent = v.label || `sys${sysid}`;
        if (!obj.parent) scene.add(obj);
    }
}

// ---- picking ------------------------------------------------------ //

function pointerPos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function onDown(e) {
    // OrbitControls drags with the left button, and a drag still ends in a
    // click event: remember where it started so a rotate does not also select.
    // The 4px distance rule in onClick is the whole drag guard (the same rule
    // the 2D canvas uses).
    downAt = pointerPos(e);
}

// onContextMenu - 三维里的右键：命中飞机才开菜单（基准面是机队级设置，不是
// 视图级的），空处保持 OrbitControls 的右键平移、不弹菜单——「在此设置原点」
// 是二维的编辑动作。平移拖拽不能在松手时弹菜单，判据与 onClick 同一条 4 px。
function onContextMenu(e) {
    e.preventDefault();
    if (!glReady()) return;
    const p = pointerPos(e);
    if (downAt && Math.hypot(p.x - downAt.x, p.y - downAt.y) > 4) return;
    const sysid = hit(p.x, p.y);
    if (sysid === null) return;
    datum.openMenu({ anchor: canvas, x: e.clientX, y: e.clientY, sysid });
}

function onClick(e) {
    if (!glReady()) return;
    const p = pointerPos(e);
    if (downAt && Math.hypot(p.x - downAt.x, p.y - downAt.y) > 4) return;
    const sysid = hit(p.x, p.y);
    if (sysid === null) { actions.clearSelection(); return; }
    if (e.ctrlKey || e.metaKey) actions.toggleMulti(sysid);
    else { actions.select(sysid); vehicle.open(sysid); }
}

function onMove(e) {
    if (!glReady()) return;
    const p = pointerPos(e);
    const sysid = hit(p.x, p.y);
    if (sysid !== hoverSysid) { hoverSysid = sysid; renderSoon(); }
}

function onLeaveCanvas() {
    if (hoverSysid !== null) { hoverSysid = null; renderSoon(); }
}

// hit - raycast the fleet points.  The threshold is a world radius derived
// from the camera distance (pure maths in three_math.pickRadiusWorld) so a
// marker stays clickable however far the fleet is zoomed out.
export function hit(px, py) {
    if (!glReady() || !pickOrder.length) return null;
    const w = canvas.clientWidth || 1;
    const h = canvas.clientHeight || 1;
    const ray = new THREE.Raycaster();
    ray.setFromCamera({ x: (px / w) * 2 - 1, y: -(py / h) * 2 + 1 }, camera);
    ray.params.Points = { threshold: pickRadiusWorld(PICK_PX, h, FOV,
        camera.position.distanceTo(controls.target)) };
    const hits = ray.intersectObject(fleetPoints, false);
    if (!hits.length) return null;
    const sysid = pickOrder[hits[0].index];
    return sysid === undefined ? null : sysid;
}

// screenPointForSysid - where a marker currently sits in css pixels.  Used by
// tools/ui_drive.js to click a known vehicle (and by any future overlay).
// Returns null unless the marker really is inside the view frustum: perspective
// division maps a point behind the camera to a plausible-looking but wrong
// screen position, and a point outside the NDC box is simply not on screen
// (clicking there would select whatever is visible instead).
export function screenPointForSysid(sysid) {
    if (!glReady()) return null;
    const v = vehicles().find((x) => x.sysid === sysid);
    if (!v) return null;
    const z = zOf(v);
    if (z === null) return null;    // not drawn: no honest place to project it
    const p = new THREE.Vector3(v.x, v.y, z).project(camera);
    // p.z > 1 is a point behind the camera (the perspective divide flips its
    // sign); |x|,|y| > 1 is outside the viewport.
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.z > 1
        || p.x < -1 || p.x > 1 || p.y < -1 || p.y > 1) return null;
    return ndcToScreen({ x: p.x, y: p.y }, canvas.clientWidth || 300,
        canvas.clientHeight || 200);
}

function renderSoon() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; draw(); });
}

// ---- the view's own toolbar --------------------------------------- //
// Mounted only while 3D is active, so the 2D bar's buttons (data-act) stay
// unambiguous and the existing ui_drive assertions that query
// '#stage .viewbar button[data-act=...]' keep matching exactly one element.
// Separate data-cam namespace for the same reason.
function ensureBar() {
    if (bar || glStatus !== 'ok') return;
    bar = document.createElement('div');
    bar.className = 'viewbar viewbar-3d';
    bar.innerHTML = `
        <button data-cam="top" title="俯视">俯视</button>
        <button data-cam="side" title="侧视">侧视</button>
        <button data-cam="north" title="正北">正北</button>
        <button data-cam="iso45" title="斜 45°">斜 45°</button>
        <button data-cam="fit" title="框住全部机位与舞步位点">框住</button>
        <button data-cam="placement" title="显示/隐藏 舞步对位图层">对位</button>`;
    bar.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-cam]');
        if (!b) return;
        const act = b.dataset.cam;
        if (act === 'fit') { fitView(); return; }
        if (act === 'placement') {
            // The SAME toggle the 2D toolbar runs (core/placement.js): it asks
            // the server for a plan and keeps it refreshed.  Flipping
            // state.showPlacementLayer here instead turned the button on and
            // drew nothing, silently, and left the plan stale afterwards.
            togglePlacementLayer();
            renderSoon();
            return;
        }
        setPreset(act, _radius);
    });
    document.getElementById('stage').appendChild(bar);
    // Same placement rule (and resize handling) as the 2D bar - see
    // core/viewbar.js.  Without the explicit top the bar sat on the filter
    // bar and swallowed clicks on the view switcher.
    unregisterBar = registerViewBar(bar);
}

function removeBar() {
    if (!bar) return;
    if (unregisterBar) { unregisterBar(); unregisterBar = null; }
    bar.remove();
    bar = null;
}
