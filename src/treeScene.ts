/**
 * 3D 圣诞树场景引擎（原生 Three.js 命令式实现）
 * 移植自 https://github.com/Vita0519/ChristmasTree （index.html 单文件）的核心逻辑：
 *  - 三态机 TREE / SCATTER / ZOOM
 *  - 金球 / 银块 / 红宝石 / 祖母绿 InstancedMesh + 树顶星 + 金色尘埃 + 星空 + Bloom
 *  - 挥动惯性旋转（手势每帧给 delta，带阻尼与回正）
 *  - 捏合抓取照片：自动选离镜头最近的照片飞到镜头前放大，背景粒子缩小突出主体
 *
 * OTools 适配：照片来自本机文件夹（PhotoSource.url，dataURL），由 React 外壳注入；
 * 不加载任何外网 HDR/模型，所有渲染资源本地生成。
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { PhotoSource } from './photos';

export const TreeState = { TREE: 'tree', SCATTER: 'scatter', ZOOM: 'zoom' } as const;
export type TreeStateValue = (typeof TreeState)[keyof typeof TreeState];

const CONFIG = {
  goldCount: 500,
  silverCount: 500,
  gemCount: 300,
  emeraldCount: 300,
  dustCount: 1000,
  treeHeight: 75,
  maxRadius: 30,
  camDistance: 110,
  bloomStrength: 0.7,
  bloomThreshold: 0.35,
  bloomRadius: 0.6,
};

interface ParticleData {
  treePos: THREE.Vector3;
  scatterPos: THREE.Vector3;
  currentPos: THREE.Vector3;
  scale: number;
  rotSpeed: THREE.Euler;
  rotation: THREE.Euler;
}

interface DustData {
  treePos: THREE.Vector3;
  scatterPos: THREE.Vector3;
  currentPos: THREE.Vector3;
  velocity: number;
}

interface PhotoMesh extends THREE.Mesh {
  userData: {
    treePos: THREE.Vector3;
    scatterPos: THREE.Vector3;
    baseRot: THREE.Euler;
    photo: PhotoSource;
  };
}

export interface TreeSceneHandle {
  setState: (state: TreeStateValue) => void;
  getState: () => TreeStateValue;
  /** 捏合抓取照片：进入 ZOOM 并选离镜头最近的照片；返回被聚焦的照片（无照片返回 null） */
  zoomToNearestPhoto: () => PhotoSource | null;
  /** 鼠标点中照片时的回调（与捏合共用同一聚焦逻辑） */
  setPhotoSelectHandler: (handler: (photo: PhotoSource) => void) => void;
  /** 退出 ZOOM 回到 SCATTER */
  exitZoom: () => void;
  /** 注入/替换照片（来自文件夹），异步解码图片拿真实宽高比 */
  setPhotos: (photos: PhotoSource[]) => Promise<void>;
  /** 手势挥动增量（弧度），带惯性 */
  addHandDelta: (dx: number, dy: number) => void;
  /** 鼠标拖拽旋转（无手势时） */
  enableMouseDrag: (enabled: boolean) => void;
  dispose: () => void;
}

function randomSpherePoint(r: number): THREE.Vector3 {
  const u = Math.random();
  const v = Math.random();
  const theta = 2 * Math.PI * u;
  const phi = Math.acos(2 * v - 1);
  return new THREE.Vector3(
    r * Math.sin(phi) * Math.cos(theta),
    r * Math.sin(phi) * Math.sin(theta),
    r * Math.cos(phi),
  );
}

export function createTreeScene(container: HTMLElement): TreeSceneHandle {
  let currentState: TreeStateValue = TreeState.TREE;
  let zoomTargetIndex = -1;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x050505);
  scene.fog = new THREE.FogExp2(0x050505, 0.002);

  const camera = new THREE.PerspectiveCamera(50, container.clientWidth / container.clientHeight, 0.1, 1000);
  camera.position.set(0, 0, CONFIG.camDistance);

  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  container.appendChild(renderer.domElement);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const ambient = new THREE.AmbientLight(0xffffff, 0.2);
  scene.add(ambient);
  const spot = new THREE.SpotLight(0xffddaa, 100);
  spot.position.set(30, 80, 50);
  spot.angle = Math.PI / 4;
  spot.penumbra = 1;
  scene.add(spot);
  const blue = new THREE.PointLight(0x4488ff, 50, 200);
  blue.position.set(-40, -20, 40);
  scene.add(blue);

  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(container.clientWidth, container.clientHeight), 1.5, 0.4, 0.85,
  );
  bloomPass.threshold = CONFIG.bloomThreshold;
  bloomPass.strength = CONFIG.bloomStrength;
  bloomPass.radius = CONFIG.bloomRadius;
  const composer = new EffectComposer(renderer);
  composer.addPass(renderPass);
  composer.addPass(bloomPass);

  const mainGroup = new THREE.Group();
  scene.add(mainGroup);

  const dummy = new THREE.Object3D();
  const tempVec = new THREE.Vector3();

  // 星空（不随树旋转）
  {
    const pos: number[] = [];
    for (let i = 0; i < 800; i += 1) {
      pos.push((Math.random() - 0.5) * 800, (Math.random() - 0.5) * 800, (Math.random() - 0.5) * 800);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    scene.add(new THREE.Points(geo, new THREE.PointsMaterial({
      color: 0x666666, size: 1, transparent: true, opacity: 0.6,
    })));
  }

  function createInstanced(geo: THREE.BufferGeometry, mat: THREE.Material, count: number): {
    mesh: THREE.InstancedMesh; data: ParticleData[];
  } {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mainGroup.add(mesh);
    const data: ParticleData[] = [];
    for (let i = 0; i < count; i += 1) {
      const h = Math.random() * CONFIG.treeHeight - CONFIG.treeHeight / 2;
      const normH = (h + CONFIG.treeHeight / 2) / CONFIG.treeHeight;
      const rMax = CONFIG.maxRadius * (1 - normH) * 1.1;
      const r = Math.sqrt(Math.random()) * rMax;
      const theta = Math.random() * Math.PI * 2;
      const treePos = new THREE.Vector3(r * Math.cos(theta), h, r * Math.sin(theta));
      data.push({
        treePos,
        scatterPos: randomSpherePoint(40 + Math.random() * 50),
        currentPos: treePos.clone(),
        scale: 0.5 + Math.random() * 0.9,
        rotSpeed: new THREE.Euler(Math.random() * 0.02, Math.random() * 0.02, 0),
        rotation: new THREE.Euler(Math.random() * Math.PI, Math.random() * Math.PI, 0),
      });
    }
    return { mesh, data };
  }

  const goldMat = new THREE.MeshPhysicalMaterial({
    color: 0xffaa00, metalness: 1, roughness: 0.15, clearcoat: 1,
    emissive: 0xaa5500, emissiveIntensity: 0.1,
  });
  const silverMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, metalness: 0.9, roughness: 0.2, clearcoat: 1,
  });
  const gemMat = new THREE.MeshPhysicalMaterial({
    color: 0xff0044, metalness: 0.1, roughness: 0, transmission: 0.6,
    thickness: 1.5, emissive: 0x550011, emissiveIntensity: 0.4,
  });
  const emeraldMat = new THREE.MeshPhysicalMaterial({
    color: 0x00aa55, metalness: 0.2, roughness: 0.1, transmission: 0.5,
    thickness: 1.5, emissive: 0x002211, emissiveIntensity: 0.3,
  });
  const gold = createInstanced(new THREE.SphereGeometry(0.7, 12, 12), goldMat, CONFIG.goldCount);
  const silver = createInstanced(new THREE.BoxGeometry(0.8, 0.8, 0.8), silverMat, CONFIG.silverCount);
  const gem = createInstanced(new THREE.OctahedronGeometry(0.8, 0), gemMat, CONFIG.gemCount);
  const emerald = createInstanced(new THREE.ConeGeometry(0.5, 1.2, 6), emeraldMat, CONFIG.emeraldCount);
  const particleGroups = [gold, silver, gem, emerald];

  // 树顶星
  const star = new THREE.Mesh(
    new THREE.OctahedronGeometry(3, 0),
    new THREE.MeshPhysicalMaterial({
      color: 0xffffff, metalness: 0.8, roughness: 0,
      emissive: 0xffffee, emissiveIntensity: 1.5,
    }),
  );
  const starTreePos = new THREE.Vector3(0, CONFIG.treeHeight / 2 + 2.5, 0);
  const starScatterPos = new THREE.Vector3(0, 60, 0);
  star.position.copy(starTreePos);
  mainGroup.add(star);

  // 金色尘埃
  const dustData: DustData[] = [];
  const dustPositions = new Float32Array(CONFIG.dustCount * 3);
  for (let i = 0; i < CONFIG.dustCount; i += 1) {
    const h = Math.random() * CONFIG.treeHeight - CONFIG.treeHeight / 2;
    const r = Math.random() * CONFIG.maxRadius + 5;
    const theta = Math.random() * Math.PI * 2;
    const x = r * Math.cos(theta);
    const z = r * Math.sin(theta);
    dustPositions[i * 3] = x;
    dustPositions[i * 3 + 1] = h;
    dustPositions[i * 3 + 2] = z;
    dustData.push({
      treePos: new THREE.Vector3(x, h, z),
      scatterPos: randomSpherePoint(70),
      currentPos: new THREE.Vector3(x, h, z),
      velocity: Math.random() * 0.05 + 0.02,
    });
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
  const dustSystem = new THREE.Points(dustGeo, new THREE.PointsMaterial({
    color: 0xffd700, size: 0.5, transparent: true, opacity: 0.4,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  mainGroup.add(dustSystem);

  // ---- 照片 ----
  let photoMeshes: PhotoMesh[] = [];
  const photoGroup = new THREE.Group();
  mainGroup.add(photoGroup);
  const photoTextures: THREE.Texture[] = [];

  function clearPhotos(): void {
    for (const mesh of photoMeshes) {
      const mat = mesh.material as THREE.MeshBasicMaterial;
      mat.dispose();
      mesh.geometry.dispose();
      photoGroup.remove(mesh);
    }
    photoMeshes = [];
    zoomTargetIndex = -1;
    photoTextures.forEach((tex) => tex.dispose());
    photoTextures.length = 0;
  }

  /** 预加载 dataURL 图片（拿真实宽高比），用已解码的 Image 建纹理 —— 与新源一致 */
  function decodeImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('image decode failed'));
      img.src = url;
    });
  }

  async function setPhotos(photos: PhotoSource[]): Promise<void> {
    clearPhotos();
    const decoded = await Promise.all(photos.map(async (photo) => {
      try {
        return { photo, img: await decodeImage(photo.url) };
      } catch {
        return null;
      }
    }));
    for (const item of decoded) {
      if (!item) continue;
      const { photo, img } = item;
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      photoTextures.push(tex);

      const aspect = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1;
      let w = 4;
      let h = 4;
      if (aspect > 1) h = 4 / aspect;
      else w = 4 * aspect;

      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }),
      ) as unknown as PhotoMesh;
      const frame = new THREE.Mesh(
        new THREE.BoxGeometry(w + 0.2, h + 0.2, 0.1),
        new THREE.MeshPhysicalMaterial({ color: 0xffd700, roughness: 0.2, metalness: 1 }),
      );
      frame.position.z = -0.06;
      mesh.add(frame);

      const hPos = (Math.random() - 0.5) * CONFIG.treeHeight;
      const normH = (hPos + CONFIG.treeHeight / 2) / CONFIG.treeHeight;
      const maxR = CONFIG.maxRadius * (1 - normH) + 2;
      const r = maxR * (0.6 + 0.4 * Math.random());
      const theta = Math.random() * Math.PI * 2;
      const treePos = new THREE.Vector3(r * Math.cos(theta), hPos, r * Math.sin(theta));
      mesh.userData = {
        treePos,
        scatterPos: randomSpherePoint(60),
        baseRot: new THREE.Euler(0, theta + Math.PI / 2, 0),
        photo,
      };
      mesh.position.copy(treePos);
      mesh.lookAt(new THREE.Vector3(0, hPos, 0));
      photoGroup.add(mesh);
      photoMeshes.push(mesh);
    }
  }

  function focusPhoto(index: number): PhotoSource | null {
    if (index < 0 || index >= photoMeshes.length) return null;
    zoomTargetIndex = index;
    currentState = TreeState.ZOOM;
    rotationVelocity.x = 0;
    rotationVelocity.y = 0;
    return photoMeshes[index].userData.photo;
  }

  function zoomToNearestPhoto(): PhotoSource | null {
    if (!photoMeshes.length) return null;
    scene.updateMatrixWorld(true);
    let minDist = Infinity;
    let bestIdx = 0;
    const camPos = camera.position;
    const worldPos = new THREE.Vector3();
    photoMeshes.forEach((mesh, idx) => {
      mesh.getWorldPosition(worldPos);
      const d = worldPos.distanceTo(camPos);
      if (d < minDist) {
        minDist = d;
        bestIdx = idx;
      }
    });
    return focusPhoto(bestIdx);
  }

  function exitZoom(): void {
    if (currentState === TreeState.ZOOM) {
      currentState = TreeState.SCATTER;
      zoomTargetIndex = -1;
    }
  }

  function setState(state: TreeStateValue): void {
    currentState = state;
    if (state !== TreeState.ZOOM) zoomTargetIndex = -1;
    if (state === TreeState.TREE) {
      rotationVelocity.x = 0;
      rotationVelocity.y = 0;
    }
    // 从 TREE 进入 SCATTER 时重置惯性参照，避免跳变
    if (state === TreeState.SCATTER) {
      lastHandPos.x = handPos.x;
      lastHandPos.y = handPos.y;
    }
  }

  // ---- 交互状态 ----
  const handPos = { x: 0, y: 0 };
  const lastHandPos = { x: 0, y: 0 };
  const rotationVelocity = { x: 0, y: 0 };
  let handPresent = false;

  function addHandDelta(dx: number, dy: number): void {
    // 手势引擎已做平滑；这里把位移转成惯性速度（照搬新源 0.2 / 0.1 系数）
    handPos.x += dx;
    handPos.y += dy;
    handPresent = true;
  }
  function setHandPresent(value: boolean): void {
    handPresent = value;
  }

  // 鼠标拖拽（无手势时的兜底旋转）+ 点照片聚焦（手势不稳时的可靠路径）
  let mouseDragging = false;
  let mouseLast = { x: 0, y: 0 };
  let mouseEnabled = true;
  let mouseDownOnCanvas = false;
  let pointerMoved = 0;
  let photoSelectHandler: ((photo: PhotoSource) => void) | null = null;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const onPointerDown = (e: PointerEvent) => {
    if (!mouseEnabled) return;
    mouseDownOnCanvas = true;
    pointerMoved = 0;
    mouseDragging = true;
    mouseLast = { x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!mouseDragging || !mouseEnabled) return;
    const dx = (e.clientX - mouseLast.x) / container.clientWidth;
    const dy = (e.clientY - mouseLast.y) / container.clientHeight;
    pointerMoved += Math.abs(e.clientX - mouseLast.x) + Math.abs(e.clientY - mouseLast.y);
    rotationVelocity.y += dx * 1.2;
    rotationVelocity.x += dy * 0.6;
    mouseLast = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: PointerEvent) => {
    mouseDragging = false;
    if (!mouseDownOnCanvas) return;
    mouseDownOnCanvas = false;
    // 拖动超过 6px 视为旋转，不算点选；已聚焦时也不重复抓取
    if (!mouseEnabled || pointerMoved > 6 || currentState === TreeState.ZOOM) return;
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    camera.updateMatrixWorld();
    scene.updateMatrixWorld(true);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(photoMeshes, false);
    const idx = hits.length ? photoMeshes.indexOf(hits[0].object as PhotoMesh) : -1;
    const photo = focusPhoto(idx);
    if (photo) photoSelectHandler?.(photo);
  };
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const next = camera.position.z + e.deltaY * 0.08;
    camera.position.z = Math.max(60, Math.min(200, next));
  };
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

  const onResize = () => {
    if (!container.clientWidth || !container.clientHeight) return;
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight);
    composer.setSize(container.clientWidth, container.clientHeight);
  };
  window.addEventListener('resize', onResize);

  // ---- 动画循环 ----
  let time = 0;
  let raf = 0;
  function animate(): void {
    raf = requestAnimationFrame(animate);
    time += 0.01;

    // 先推进旋转，再刷新世界矩阵；这样聚焦照片的目标点用的是本帧的组变换，
    // 不会追着上一帧的 matrixWorld 跑，避免放大后照片缓慢漂移。
    if (currentState === TreeState.ZOOM) {
      // 聚焦时冻结场景旋转，只衰减残余惯性
      rotationVelocity.x *= 0.8;
      rotationVelocity.y *= 0.8;
    } else if (currentState === TreeState.SCATTER) {
      if (handPresent) {
        // 手势位移直接累加成角度：挥多少转多少，可以连续转整圈；
        // 之前走「速度 + 阻尼」会在原地小幅跟随并逐渐停下，转不到全方位。
        const deltaX = handPos.x - lastHandPos.x;
        const deltaY = handPos.y - lastHandPos.y;
        if (Math.abs(deltaX) > 0.001) mainGroup.rotation.y += deltaX * 2.2;
        if (Math.abs(deltaY) > 0.001) mainGroup.rotation.x += deltaY * 1.4;
        rotationVelocity.x = 0;
        rotationVelocity.y = 0;
        lastHandPos.x = handPos.x;
        lastHandPos.y = handPos.y;
        handPresent = false;
      }
      mainGroup.rotation.y += rotationVelocity.y;
      mainGroup.rotation.x += rotationVelocity.x;
      // 惯性只衰减残余速度，不再把俯仰角拉回原位：
      // 否则转到上/下方后会被慢慢拽回，没法完整看一圈。
      rotationVelocity.y *= 0.9;
      rotationVelocity.x *= 0.9;
    } else {
      // 聚合态保留手动转到的俯仰角，只保留缓慢自转
      mainGroup.rotation.y += 0.004;
    }
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld();

    const isZoom = currentState === TreeState.ZOOM;
    const isTree = currentState === TreeState.TREE;

    // 粒子
    for (const { mesh, data } of particleGroups) {
      for (let i = 0; i < data.length; i += 1) {
        const item = data[i];
        let target = isTree ? item.treePos : item.scatterPos;
        if (isZoom) target = item.scatterPos;
        if (!isTree) item.currentPos.y += Math.sin(time + i * 0.1) * 0.01;
        item.currentPos.lerp(target, 0.08);
        item.rotation.x += item.rotSpeed.x;
        item.rotation.y += item.rotSpeed.y;
        let s = item.scale;
        if (isZoom) s *= 0.5;
        dummy.position.copy(item.currentPos);
        dummy.rotation.copy(item.rotation);
        dummy.scale.setScalar(s);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }

    // 尘埃
    const dp = dustSystem.geometry.attributes.position.array as Float32Array;
    for (let i = 0; i < dustData.length; i += 1) {
      const item = dustData[i];
      if (isTree) {
        item.currentPos.y += item.velocity;
        if (item.currentPos.y > CONFIG.treeHeight / 2) item.currentPos.y = -CONFIG.treeHeight / 2;
        const rMax = CONFIG.maxRadius * (1 - (item.currentPos.y + CONFIG.treeHeight / 2) / CONFIG.treeHeight) + 5;
        const rCurr = Math.sqrt(item.currentPos.x ** 2 + item.currentPos.z ** 2);
        if (rCurr > rMax) {
          item.currentPos.x *= 0.95;
          item.currentPos.z *= 0.95;
        }
      } else {
        item.currentPos.lerp(item.scatterPos, 0.05);
      }
      dp[i * 3] = item.currentPos.x;
      dp[i * 3 + 1] = item.currentPos.y;
      dp[i * 3 + 2] = item.currentPos.z;
    }
    dustSystem.geometry.attributes.position.needsUpdate = true;

    // 照片
    photoMeshes.forEach((mesh, idx) => {
      let targetPos: THREE.Vector3;
      let targetScale = 2;
      if (isZoom && idx === zoomTargetIndex) {
        // 相机默认朝本地 -Z 看：+80 是相机背后，照片会被放到视锥外，永远看不见。
        // 用 -60 放到镜头正前方，并把照片放大到占据画面一半左右。
        const camFront = new THREE.Vector3(0, 0, -60).applyMatrix4(camera.matrixWorld);
        targetPos = mainGroup.worldToLocal(camFront);
        targetScale = 7;
        mesh.lookAt(camera.position);
      } else {
        targetPos = isTree ? mesh.userData.treePos : mesh.userData.scatterPos;
        if (!isTree) mesh.position.y += Math.sin(time + idx) * 0.02;
        if (currentState === TreeState.SCATTER) targetScale = 3;
        if (isTree) {
          mesh.rotation.copy(mesh.userData.baseRot);
          mesh.rotation.y += 0.01;
        } else {
          mesh.lookAt(camera.position);
        }
      }
      mesh.position.lerp(targetPos, 0.1);
      mesh.scale.setScalar(THREE.MathUtils.lerp(mesh.scale.x, targetScale, 0.1));
    });

    // 树顶星
    const starTarget = isTree ? starTreePos : starScatterPos;
    star.position.lerp(starTarget, 0.05);
    star.rotation.y += 0.01;

    composer.render();
  }
  animate();

  return {
    setState,
    getState: () => currentState,
    zoomToNearestPhoto,
    setPhotoSelectHandler: (handler) => { photoSelectHandler = handler; },
    exitZoom,
    setPhotos,
    addHandDelta,
    enableMouseDrag: (enabled: boolean) => { mouseEnabled = enabled; },
    dispose: () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('wheel', onWheel);
      clearPhotos();
      for (const { mesh } of particleGroups) mesh.geometry.dispose();
      goldMat.dispose(); silverMat.dispose(); gemMat.dispose(); emeraldMat.dispose();
      pmrem.dispose();
      composer.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) container.removeChild(renderer.domElement);
    },
  };
}
