import { Box3, BufferAttribute, BufferGeometry, Matrix3, Matrix4, Mesh, Vector3, type Material, type Object3D } from "three";

/**
 * What makes real bricks read as glossy, each on its own: their faces are never perfectly flat nor perfectly aligned,
 * so reflections run across every brick a little differently. Only the normals lean (the shape stays exact): outwards
 * towards the brick's sides by BRICK_BULGE, and the whole brick by a random share of BRICK_TILT (radians, roughly).
 * Baked in here, so it costs nothing to draw.
 */
const BRICK_BULGE = 0.16;
const BRICK_TILT = 0.03;
const SMALLEST = new Vector3(1e-6, 1e-6, 1e-6);

/** A fixed pseudo-random number in -1 … 1 for a seed. */
function wobble(seed: number): number {
  const x = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

/**
 * Merges the bricks of a rigged model that always move together: per joint pivot (jnt_*, or the model itself for the
 * trunk) and material, all meshes become one, in the pivot's own space. The shape is the same; the number of draw
 * calls drops several times over, which is what a slow phone's processor spends most of a frame on.
 * Expects static meshes with indexed positions and normals only (as this export has). Returns the new geometries.
 */
export function mergeByJoint(model: Object3D): BufferGeometry[] {
  model.updateMatrixWorld(true);
  const groups = new Map<Object3D, Map<Material, Mesh[]>>();
  model.traverse((object) => {
    if (!(object instanceof Mesh) || Array.isArray(object.material)) return;
    let joint: Object3D = object;
    while (joint !== model && !(joint !== object && joint.name.startsWith("jnt_")) && joint.parent) joint = joint.parent;
    const byMaterial = groups.get(joint) ?? new Map<Material, Mesh[]>();
    groups.set(joint, byMaterial);
    const meshes = byMaterial.get(object.material);
    if (meshes) meshes.push(object);
    else byMaterial.set(object.material, [object]);
  });

  const geometries: BufferGeometry[] = [];
  for (const [joint, byMaterial] of groups) {
    const toJoint = joint.matrixWorld.clone().invert();
    for (const [material, meshes] of byMaterial) {
      const geometry = mergeMeshes(meshes, toJoint);
      geometries.push(geometry);
      const merged = new Mesh(geometry, material);
      merged.name = `${joint.name || "trunk"} ${material.name}`;
      // Only now: a mesh can itself hold others, which must have been measured in place first.
      joint.add(merged);
    }
  }
  for (const byMaterial of groups.values()) for (const meshes of byMaterial.values()) for (const mesh of meshes) dropMesh(mesh);
  pruneEmpty(model);
  return geometries;
}

function mergeMeshes(meshes: readonly Mesh[], toJoint: Matrix4): BufferGeometry {
  let vertices = 0;
  let indices = 0;
  for (const { geometry } of meshes) {
    vertices += geometry.attributes.position.count;
    indices += geometry.index?.count ?? geometry.attributes.position.count;
  }
  const position = new Float32Array(vertices * 3);
  const normal = new Float32Array(vertices * 3);
  const index = new Uint32Array(indices);
  const matrix = new Matrix4();
  const normalMatrix = new Matrix3();
  const v = new Vector3();
  const centre = new Vector3();
  const half = new Vector3();
  const tilt = new Vector3();
  const bulge = new Vector3();
  let vertexAt = 0;
  let indexAt = 0;
  for (const [brick, { geometry, matrixWorld }] of meshes.entries()) {
    matrix.multiplyMatrices(toJoint, matrixWorld);
    normalMatrix.getNormalMatrix(matrix);
    const { position: p, normal: n } = geometry.attributes;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox ?? new Box3();
    centre.addVectors(min, max).multiplyScalar(0.5);
    half.subVectors(max, min).multiplyScalar(0.5).max(SMALLEST);
    tilt.set(wobble(brick), wobble(brick + 0.31), wobble(brick + 0.67)).multiplyScalar(BRICK_TILT);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(matrix).toArray(position, (vertexAt + i) * 3);
      bulge.fromBufferAttribute(p, i).sub(centre).divide(half).multiplyScalar(BRICK_BULGE).add(tilt);
      v.fromBufferAttribute(n, i).add(bulge).applyNormalMatrix(normalMatrix).toArray(normal, (vertexAt + i) * 3);
    }
    const count = geometry.index?.count ?? p.count;
    // A mirrored part's triangles turn inside out: swap two corners of each.
    const mirrored = matrix.determinant() < 0;
    for (let i = 0; i < count; i++) {
      const corner = mirrored ? i - (i % 3) + (2 - (i % 3)) : i;
      index[indexAt + i] = vertexAt + (geometry.index ? geometry.index.getX(corner) : corner);
    }
    vertexAt += p.count;
    indexAt += count;
  }
  const merged = new BufferGeometry();
  merged.setAttribute("position", new BufferAttribute(position, 3));
  merged.setAttribute("normal", new BufferAttribute(normal, 3));
  merged.setIndex(new BufferAttribute(index, 1));
  return merged;
}

/** Takes a merged mesh out, keeping anything nested under it (joint pivots included) exactly where it is. */
function dropMesh(mesh: Mesh): void {
  const parent = mesh.parent;
  if (!parent) return;
  for (const child of [...mesh.children]) parent.attach(child);
  mesh.removeFromParent();
}

/** Drops the nodes left with nothing in them (joint pivots stay), so three.js has less to walk every frame. */
function pruneEmpty(object: Object3D): void {
  for (const child of [...object.children]) {
    pruneEmpty(child);
    if (!(child instanceof Mesh) && child.children.length === 0 && !child.name.startsWith("jnt_")) child.removeFromParent();
  }
}