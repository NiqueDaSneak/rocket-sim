import * as THREE from 'three';

export interface PBRSet {
  albedo?: THREE.Texture;
  normal?: THREE.Texture;
  roughness?: THREE.Texture;
}

/**
 * Loads a generated PBR texture set from /public/assets/textures/<name>/.
 * Each map is best-effort: a missing file resolves to undefined rather than
 * throwing, so callers can opt in to whichever maps exist.
 */
export async function loadPBRSet(name: string): Promise<PBRSet> {
  const loader = new THREE.TextureLoader();
  const tryLoad = async (path: string): Promise<THREE.Texture | undefined> => {
    try {
      const t = await loader.loadAsync(path);
      t.colorSpace = path.includes('albedo') ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      return t;
    } catch {
      return undefined;
    }
  };
  const [albedo, normal, roughness] = await Promise.all([
    tryLoad(`/assets/textures/${name}/albedo.png`),
    tryLoad(`/assets/textures/${name}/normal.png`),
    tryLoad(`/assets/textures/${name}/roughness.png`),
  ]);
  return { albedo, normal, roughness };
}
