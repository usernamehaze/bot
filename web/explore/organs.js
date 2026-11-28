/* (v343) Organs from the Labs' 3D body, for Cassie's drawings: a body system (the heart and vessels, the gut, the
   nerves, the kidneys) is cut out of the same scanned atlas the Labs' Human body 3D shows (explore/body/, its licence in
   body/README.md), one group per part of the drawing, with a faint outline of the body around them, so every organ is
   its real shape in its real place. Where something flows through them (blood, air, food, a nerve signal) its path is
   worked out from where those organs really are: a "via" waypoint is an organ, or one end of it ("aorta^" its top,
   "oesophagus_" its bottom, "femoral_artery_l<" its far left...). */
import * as THREE from './three.module.min.js';
import { GLTFLoader } from './GLTFLoader.js';
import { MeshoptDecoder } from './meshopt_decoder.module.js';
import { tissueMaterial } from './tissue.js';
import { smoothNormals } from './body3d.js';

let index = null, indexP = null;
const chunks = new Map(); // file -> Promise<gltf scene>
async function loadIndex(base) {
  if (index) return index;
  if (!indexP) indexP = fetch(base + 'body/index.json').then((r) => r.json()).then((d) => {
    d.byId = new Map(); d.s.forEach((r, i) => { if (!d.byId.has(r[0])) d.byId.set(r[0], i); });
    d.kids = d.s.map(() => []); d.s.forEach((r, i) => { if (r[3] >= 0) d.kids[r[3]].push(i); });
    d.hasMesh = new Set(d.mesh.filter((x) => x >= 0));
    d.chunks = d.chunks.filter((c) => !/fasciae/.test(c.file));
    index = d; return d;
  });
  return indexP;
}
const partsOf = (d, id) => { const out = new Set(), si = d.byId.get(id); if (si == null) return out; const st = [si]; while (st.length) { const i = st.pop(); if (d.hasMesh.has(i)) out.add(i); st.push(...d.kids[i]); } return out; };
function loadChunk(base, file) {
  if (!chunks.has(file)) { const l = new GLTFLoader(); l.setMeshoptDecoder(MeshoptDecoder); chunks.set(file, l.loadAsync(base + 'body/' + file).then((g) => g.scene)); }
  return chunks.get(file);
}
// the triangles of one set of structures, as one mesh (its own copy of the points it uses)
function cut(src, keep, d) {
  const g = src.geometry, ids = g.attributes._id, full = g.index.array, pos = g.attributes.position, map = new Map(), P = [], I = [];
  for (let t = 0; t < full.length; t += 3) {
    if (!keep.has(d.mesh[ids.getX(full[t])])) continue;
    for (let k = 0; k < 3; k++) { const v = full[t + k]; let j = map.get(v); if (j === undefined) { j = map.size; map.set(v, j); P.push(pos.getX(v), pos.getY(v), pos.getZ(v)); } I.push(j); }
  }
  if (!I.length) return null;
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3));
  out.setIndex(new THREE.BufferAttribute(P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I), 1));
  src.updateWorldMatrix(true, false); out.applyMatrix4(src.matrixWorld);
  smoothNormals(out);
  return out;
}
// (v352) a girl's organs: the scanned body is a man's, so the womb, tubes, ovaries and vagina are modelled (as the Labs'
// Human body does, explore/body3d.js), to textbook sizes, from where the real bladder is: in metres, the body facing +z
const FEMALE_IDS = new Set(['uterus', 'cervix_of_uterus', 'uterine_tube_l', 'uterine_tube_r', 'ovary_l', 'ovary_r', 'vagina']);
function femaleOrgans(bl) {
  const out = new Map(), c = bl.getCenter(new THREE.Vector3()), size = bl.getSize(new THREE.Vector3());
  const tube = (pts, r, seg = 40) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, 10, false);
  const cervixAt = new THREE.Vector3(c.x, bl.min.y + size.y * 0.45, bl.min.z - 0.012);
  const tilt = new THREE.Matrix4().makeRotationX(1.05), place = new THREE.Matrix4().makeTranslation(cervixAt.x, cervixAt.y, cervixAt.z).multiply(tilt);
  const pear = new THREE.LatheGeometry([[0.0, 0.0], [0.013, 0.002], [0.016, 0.012], [0.021, 0.03], [0.025, 0.046], [0.024, 0.058], [0.018, 0.068], [0.009, 0.074], [0.0, 0.0755]].map(([x, y]) => new THREE.Vector2(x, y)), 28);
  pear.scale(1, 1, 0.62); pear.applyMatrix4(place); out.set('uterus', [pear]);
  const cx = new THREE.CylinderGeometry(0.0125, 0.012, 0.026, 22, 1, false).translate(0, -0.012, 0).scale(1, 1, 0.8); cx.applyMatrix4(place); out.set('cervix_of_uterus', [cx]);
  for (const side of [-1, 1]) {
    const horn = new THREE.Vector3(0.022 * side, 0.06, 0).applyMatrix4(place);
    const ovary = horn.clone().add(new THREE.Vector3(0.068 * side, -0.035, -0.022));
    const pts = [horn, horn.clone().add(new THREE.Vector3(0.035 * side, 0.012, -0.004)), horn.clone().add(new THREE.Vector3(0.07 * side, 0.004, -0.014)), ovary.clone().add(new THREE.Vector3(0.016 * side, 0.02, -0.004)), ovary.clone().add(new THREE.Vector3(0.004 * side, 0.012, 0.006))];
    out.set(side < 0 ? 'uterine_tube_r' : 'uterine_tube_l', [tube(pts, 0.0035)]);
    const ov = new THREE.SphereGeometry(1, 24, 16).scale(0.017, 0.0105, 0.009); ov.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.3, 0.4 * side, 0.5 * side))); ov.translate(ovary.x, ovary.y, ovary.z);
    out.set(side < 0 ? 'ovary_r' : 'ovary_l', [ov]);
  }
  out.set('vagina', [tube([cervixAt.clone().add(new THREE.Vector3(0, -0.01, -0.004)), cervixAt.clone().add(new THREE.Vector3(0, -0.045, 0.006)), cervixAt.clone().add(new THREE.Vector3(0, -0.085, 0.02))], 0.011, 24)]);
  return out;
}
const KIND = (layer) => ({ cardiovascular: 'cardiovascular', visceral: 'visceral', nervous: 'nervous', muscular: 'muscular', skeletal: 'skeletal', regions: 'regions', lymphoid: 'lymphoid' })[layer] || 'visceral';
// parts: [{ id, of: [structure ids], color, skin? }] → { groups: Map(id -> THREE.Group), at(waypoint) -> Vector3|null, box }
export async function organs(base, parts, { size = 5 } = {}) {
  const d = await loadIndex(base);
  const want = parts.map((p) => { const s = new Set(); (p.of || []).forEach((id) => partsOf(d, id).forEach((i) => s.add(i))); return { p, s }; });
  const all = new Set(); want.forEach((w) => w.s.forEach((i) => all.add(i)));
  const girl = parts.some((p) => (p.of || []).some((id) => FEMALE_IDS.has(id))), bladder = girl ? partsOf(d, 'urinary_bladder') : new Set();
  bladder.forEach((i) => all.add(i)); // (her organs are placed from the bladder, so its file is read too)
  const files = d.chunks.filter((c) => { for (let m = c.meshStart; m < c.meshStart + c.meshCount; m++) if (all.has(d.mesh[m])) return true; return false; });
  const scenes = await Promise.all(files.map((c) => loadChunk(base, c.file).then((sc) => ({ sc, layer: d.systems[c.sys] }))));
  const groups = new Map(), raw = new THREE.Group();
  let made = new Map();
  if (girl) {
    const bl = new THREE.Box3(), v = new THREE.Vector3();
    for (const { sc } of scenes) sc.traverse((o) => { if (!o.isMesh || !o.geometry.attributes._id) return; const ids = o.geometry.attributes._id, pos = o.geometry.attributes.position; o.updateWorldMatrix(true, false); for (let i = 0; i < ids.count; i++) if (bladder.has(d.mesh[ids.getX(i)])) bl.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)); });
    if (!bl.isEmpty()) made = femaleOrgans(bl);
  }
  for (const { p, s } of want) {
    const g = new THREE.Group(); g.name = p.id;
    for (const { sc, layer } of scenes) sc.traverse((o) => {
      if (!o.isMesh || !o.geometry.attributes._id) return;
      const geo = cut(o, s, d); if (!geo) return;
      const skin = !!p.skin, see = skin ? 0.1 : p.faint ? 0.38 : 1;
      const m = tissueMaterial(THREE, KIND(layer), { vertexColors: false, color: new THREE.Color(p.color || '#c98270'), side: THREE.DoubleSide, transparent: true, opacity: see, depthWrite: see === 1 });
      const mesh = new THREE.Mesh(geo, m); mesh.userData.tissue = KIND(layer); if (see < 1) { mesh.renderOrder = skin ? -1 : 1; mesh.userData.keepOpacity = see; }
      g.add(mesh);
    });
    (p.of || []).forEach((id) => (made.get(id) || []).forEach((geo) => {
      const m = tissueMaterial(THREE, 'visceral', { vertexColors: false, color: new THREE.Color(p.color || '#d98c9a'), side: THREE.DoubleSide, transparent: true, opacity: p.faint ? 0.38 : 1, depthWrite: !p.faint });
      smoothNormals(geo); geo.userData.raw = geo.attributes.position.clone(); const mesh = new THREE.Mesh(geo, m); mesh.userData.tissue = 'visceral'; g.add(mesh);
    }));
    if (g.children.length) { groups.set(p.id, g); raw.add(g); }
  }
  // the system's own size: centred on 0, about `size` across (the skin outline does not count)
  const box = new THREE.Box3(); groups.forEach((g, id) => { if (!(parts.find((p) => p.id === id) || {}).skin) box.expandByObject(g); });
  if (box.isEmpty()) return null;
  const mid = box.getCenter(new THREE.Vector3()), k = size / Math.max(...box.getSize(new THREE.Vector3()).toArray());
  const fit = (v) => v.clone().sub(mid).multiplyScalar(k);
  groups.forEach((g) => g.children.forEach((m) => { m.geometry.translate(-mid.x, -mid.y, -mid.z); m.geometry.scale(k, k, k); m.geometry.computeBoundingBox(); const c = m.geometry.boundingBox.getCenter(new THREE.Vector3()); m.geometry.translate(-c.x, -c.y, -c.z); m.position.copy(c); m.geometry.computeBoundingBox(); m.geometry.computeBoundingSphere(); })); // (each piece centred on itself, so it grows in its own place)
  // a waypoint: the middle of an organ's points, or one end of it (^ top, _ bottom, < left, > right, + front, - back)
  const pts = new Map();
  const pointsOf = (id) => {
    if (pts.has(id)) return pts.get(id);
    if (made.has(id)) { const out = []; made.get(id).forEach((geo) => { const pos = geo.userData.raw || geo.attributes.position; for (let i = 0; i < pos.count; i += 3) out.push(fit(new THREE.Vector3().fromBufferAttribute(pos, i))); }); pts.set(id, out); return out; }
    const s = partsOf(d, id), out = [];
    for (const { sc } of scenes) sc.traverse((o) => { if (!o.isMesh || !o.geometry.attributes._id) return; const ids = o.geometry.attributes._id, pos = o.geometry.attributes.position; o.updateWorldMatrix(true, false); const v = new THREE.Vector3(); for (let i = 0; i < ids.count; i += 3) if (s.has(d.mesh[ids.getX(i)])) out.push(fit(v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld))); });
    pts.set(id, out); return out;
  };
  const at = (w) => {
    const m = String(w).match(/^([a-z0-9_]+?)([\^_<>+-]?)$/); if (!m) return null;
    const P = pointsOf(m[1]); if (!P.length) return null;
    const avg = (L) => L.reduce((a, b) => a.add(b), new THREE.Vector3()).multiplyScalar(1 / L.length);
    if (!m[2]) return avg(P);
    const key = { '^': (v) => v.y, _: (v) => -v.y, '<': (v) => -v.x, '>': (v) => v.x, '+': (v) => v.z, '-': (v) => -v.z }[m[2]];
    const sorted = P.slice().sort((a, b) => key(b) - key(a));
    return avg(sorted.slice(0, Math.max(1, Math.ceil(sorted.length * 0.04))));
  };
  return { groups, at };
}
