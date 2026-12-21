import { ACESFilmicToneMapping, AmbientLight, Box3, DirectionalLight, HemisphereLight, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Vector3, WebGLRenderer, type Object3D } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';

/** Draws a .glb or .stl in `el`, turning slowly until touched. Returns how to stop. */
export async function showModel(el: HTMLElement, url: string, stl: boolean): Promise<() => void> {
  const buf = await fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))));
  let obj: Object3D;
  if (stl) obj = new Mesh(new STLLoader().parse(buf), new MeshStandardMaterial({ color: 0xb8bcc4, roughness: 0.6, metalness: 0.1 }));
  else obj = (await new GLTFLoader().parseAsync(buf, '')).scene;
  const box = new Box3().setFromObject(obj);
  const size = box.getSize(new Vector3()).length() || 1;
  obj.position.sub(box.getCenter(new Vector3()));
  const scene = new Scene();
  scene.add(obj, new HemisphereLight(0xffffff, 0x8890a0, 2.2), new AmbientLight(0xffffff, 0.4));
  const sun = new DirectionalLight(0xffffff, 2.4);
  sun.position.set(1, 1.6, 1.2);
  scene.add(sun);
  const cam = new PerspectiveCamera(40, 1, size / 200, size * 20);
  cam.position.set(size * 0.7, size * 0.45, size * 0.95);
  const gl = new WebGLRenderer({ antialias: true, alpha: true });
  gl.toneMapping = ACESFilmicToneMapping;
  gl.setPixelRatio(Math.min(devicePixelRatio, 2));
  el.appendChild(gl.domElement);
  const turn = new OrbitControls(cam, gl.domElement);
  turn.enableDamping = true;
  turn.autoRotate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  turn.autoRotateSpeed = 1.2;
  turn.addEventListener('start', () => (turn.autoRotate = false));
  const fit = () => {
    const w = el.clientWidth || 1;
    const h = el.clientHeight || 1;
    gl.setSize(w, h);
    cam.aspect = w / h;
    cam.updateProjectionMatrix();
  };
  fit();
  const ro = new ResizeObserver(fit);
  ro.observe(el);
  gl.setAnimationLoop(() => (turn.update(), gl.render(scene, cam)));
  return () => {
    ro.disconnect();
    gl.setAnimationLoop(null);
    turn.dispose();
    gl.dispose();
    gl.domElement.remove();
  };
}
