/**
 * 圣诞记忆树 · OTools 插件版
 * 移植自 https://github.com/moleculemmeng020425/christmas-tree （MIT）
 * 主要改动：
 *  - 照片来源改为「内置示例 + 本机相册文件夹」，适配宿主文件读取；
 *  - 去掉联网 HDR 环境贴图，改为纯本地灯光，打开即用；
 *  - 手势识别改为按需开启，关闭时不下载模型、不请求摄像头；
 *  - 增加 OTools 面板风格的工具栏与状态提示。
 */
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, extend, useFrame, useThree } from '@react-three/fiber';
import {
  Float,
  OrbitControls,
  PerspectiveCamera,
  shaderMaterial,
  Sparkles,
  Stars,
  useTexture,
} from '@react-three/drei';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import * as THREE from 'three';
import { MathUtils } from 'three';
import * as random from 'maath/random';
import { t } from './i18n';
import { loadPhotosFromFolder, SAMPLE_PHOTOS, type PhotoSource } from './photos';
import { useGestureControl, type TreeAction } from './gesture';

const CONFIG = {
  colors: {
    emerald: '#004225',
    gold: '#FFD700',
    silver: '#ECEFF1',
    red: '#D32F2F',
    white: '#FFFFFF',
    warmLight: '#FFD54F',
    lights: ['#FF0000', '#00FF00', '#0000FF', '#FFFF00'],
    borders: ['#FFFAF0', '#F0E68C', '#E6E6FA', '#FFB6C1', '#98FB98', '#87CEFA', '#FFDAB9'],
    giftColors: ['#D32F2F', '#FFD700', '#1976D2', '#2E7D32'],
  },
  counts: { foliage: 15000, ornaments: 300, elements: 200, lights: 400 },
  tree: { height: 22, radius: 9 },
};

const FoliageMaterial = shaderMaterial(
  { uTime: 0, uColor: new THREE.Color(CONFIG.colors.emerald), uProgress: 0 },
  `uniform float uTime; uniform float uProgress; attribute vec3 aTargetPos; attribute float aRandom;
  varying vec2 vUv; varying float vMix;
  float cubicInOut(float t) { return t < 0.5 ? 4.0 * t * t * t : 0.5 * pow(2.0 * t - 2.0, 3.0) + 1.0; }
  void main() {
    vUv = uv;
    vec3 noise = vec3(sin(uTime * 1.5 + position.x), cos(uTime + position.y), sin(uTime * 1.5 + position.z)) * 0.15;
    float t = cubicInOut(uProgress);
    vec3 finalPos = mix(position, aTargetPos + noise, t);
    vec4 mvPosition = modelViewMatrix * vec4(finalPos, 1.0);
    gl_PointSize = (60.0 * (1.0 + aRandom)) / -mvPosition.z;
    gl_Position = projectionMatrix * mvPosition;
    vMix = t;
  }`,
  `uniform vec3 uColor; varying float vMix;
  void main() {
    float r = distance(gl_PointCoord, vec2(0.5)); if (r > 0.5) discard;
    vec3 finalColor = mix(uColor * 0.3, uColor * 1.2, vMix);
    gl_FragColor = vec4(finalColor, 1.0);
  }`,
);
extend({ FoliageMaterial });

function getTreePosition(): [number, number, number] {
  const h = CONFIG.tree.height;
  const rBase = CONFIG.tree.radius;
  const y = Math.random() * h - h / 2;
  const normalizedY = (y + h / 2) / h;
  const currentRadius = rBase * (1 - normalizedY);
  const theta = Math.random() * Math.PI * 2;
  const r = Math.random() * currentRadius;
  return [r * Math.cos(theta), y, r * Math.sin(theta)];
}

function Foliage({ state }: { state: TreeAction }) {
  const materialRef = useRef<any>(null);
  const { positions, targetPositions, randoms } = useMemo(() => {
    const count = CONFIG.counts.foliage;
    const positions = new Float32Array(count * 3);
    const targetPositions = new Float32Array(count * 3);
    const randoms = new Float32Array(count);
    const spherePoints = random.inSphere(new Float32Array(count * 3), { radius: 25 }) as Float32Array;
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = spherePoints[i * 3];
      positions[i * 3 + 1] = spherePoints[i * 3 + 1];
      positions[i * 3 + 2] = spherePoints[i * 3 + 2];
      const [tx, ty, tz] = getTreePosition();
      targetPositions[i * 3] = tx;
      targetPositions[i * 3 + 1] = ty;
      targetPositions[i * 3 + 2] = tz;
      randoms[i] = Math.random();
    }
    return { positions, targetPositions, randoms };
  }, []);

  useFrame((rootState, delta) => {
    if (!materialRef.current) return;
    materialRef.current.uTime = rootState.clock.elapsedTime;
    const target = state === 'FORMED' ? 1 : 0;
    materialRef.current.uProgress = MathUtils.damp(materialRef.current.uProgress, target, 1.5, delta);
  });

  return (
    <points>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aTargetPos" args={[targetPositions, 3]} />
        <bufferAttribute attach="attributes-aRandom" args={[randoms, 1]} />
      </bufferGeometry>
      <foliageMaterial ref={materialRef} transparent depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
}

function PhotoOrnaments({ state, photos, onSelect }: {
  state: TreeAction;
  photos: PhotoSource[];
  onSelect: (photo: PhotoSource) => void;
}) {
  const urls = photos.map((photo) => photo.url);
  const textures = useTexture(urls) as THREE.Texture[];
  const count = CONFIG.counts.ornaments;
  const groupRef = useRef<THREE.Group>(null);
  const borderGeometry = useMemo(() => new THREE.PlaneGeometry(1.2, 1.5), []);
  const photoGeometry = useMemo(() => new THREE.PlaneGeometry(1, 1), []);

  useEffect(() => {
    textures.forEach((texture) => { texture.colorSpace = THREE.SRGBColorSpace; });
  }, [textures]);

  const data = useMemo(() => {
    return new Array(count).fill(0).map((_, i) => {
      const chaosPos = new THREE.Vector3(
        (Math.random() - 0.5) * 70,
        (Math.random() - 0.5) * 70,
        (Math.random() - 0.5) * 70,
      );
      const h = CONFIG.tree.height;
      const y = Math.random() * h - h / 2;
      const radius = (CONFIG.tree.radius * (1 - (y + h / 2) / h)) + 0.5;
      const theta = Math.random() * Math.PI * 2;
      const targetPos = new THREE.Vector3(radius * Math.cos(theta), y, radius * Math.sin(theta));
      const isBig = Math.random() < 0.2;
      const baseScale = isBig ? 2.2 : 0.8 + Math.random() * 0.6;
      const weight = 0.8 + Math.random() * 1.2;
      const borderColor = CONFIG.colors.borders[Math.floor(Math.random() * CONFIG.colors.borders.length)];
      return {
        chaosPos, targetPos, scale: baseScale, weight,
        textureIndex: i % textures.length,
        borderColor,
        currentPos: chaosPos.clone(),
        chaosRotation: new THREE.Euler(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI),
        rotationSpeed: {
          x: (Math.random() - 0.5) * 1,
          y: (Math.random() - 0.5) * 1,
          z: (Math.random() - 0.5) * 1,
        },
        wobbleOffset: Math.random() * 10,
        wobbleSpeed: 0.5 + Math.random() * 0.5,
      };
    });
  }, [textures, count]);

  useFrame((stateObj, delta) => {
    if (!groupRef.current) return;
    const formed = state === 'FORMED';
    const time = stateObj.clock.elapsedTime;
    groupRef.current.children.forEach((group, i) => {
      const item = data[i];
      if (!item) return;
      const target = formed ? item.targetPos : item.chaosPos;
      item.currentPos.lerp(target, delta * (formed ? 0.8 * item.weight : 0.5));
      group.position.copy(item.currentPos);
      if (formed) {
        group.lookAt(new THREE.Vector3(group.position.x * 2, group.position.y + 0.5, group.position.z * 2));
        group.rotation.x += Math.sin(time * item.wobbleSpeed + item.wobbleOffset) * 0.05;
        group.rotation.z += Math.cos(time * item.wobbleSpeed * 0.8 + item.wobbleOffset) * 0.05;
      } else {
        group.rotation.x += delta * item.rotationSpeed.x;
        group.rotation.y += delta * item.rotationSpeed.y;
        group.rotation.z += delta * item.rotationSpeed.z;
      }
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((item, i) => {
        const texture = textures[item.textureIndex];
        const photo = photos[item.textureIndex];
        const handleClick = (event: { stopPropagation: () => void }) => {
          event.stopPropagation();
          if (photo) onSelect(photo);
        };
        const handleOver = () => { document.body.style.cursor = 'zoom-in'; };
        const handleOut = () => { document.body.style.cursor = ''; };
        const userData = { photo };
        return (
          <group key={i} scale={[item.scale, item.scale, item.scale]} rotation={state === 'CHAOS' ? item.chaosRotation : [0, 0, 0]}>
            <group position={[0, 0, 0.015]}>
              <mesh geometry={photoGeometry} userData={userData} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
                <meshStandardMaterial map={texture} roughness={0.5} metalness={0}
                  emissive={CONFIG.colors.white} emissiveMap={texture} emissiveIntensity={1} side={THREE.FrontSide} />
              </mesh>
              <mesh geometry={borderGeometry} position={[0, -0.15, -0.01]} userData={userData} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
                <meshStandardMaterial color={item.borderColor} roughness={0.9} metalness={0} side={THREE.FrontSide} />
              </mesh>
            </group>
            <group position={[0, 0, -0.015]} rotation={[0, Math.PI, 0]}>
              <mesh geometry={photoGeometry} userData={userData} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
                <meshStandardMaterial map={texture} roughness={0.5} metalness={0}
                  emissive={CONFIG.colors.white} emissiveMap={texture} emissiveIntensity={1} side={THREE.FrontSide} />
              </mesh>
              <mesh geometry={borderGeometry} position={[0, -0.15, -0.01]} userData={userData} onClick={handleClick} onPointerOver={handleOver} onPointerOut={handleOut}>
                <meshStandardMaterial color={item.borderColor} roughness={0.9} metalness={0} side={THREE.FrontSide} />
              </mesh>
            </group>
          </group>
        );
      })}
    </group>
  );
}

function ChristmasElements({ state }: { state: TreeAction }) {
  const count = CONFIG.counts.elements;
  const groupRef = useRef<THREE.Group>(null);
  const boxGeometry = useMemo(() => new THREE.BoxGeometry(0.8, 0.8, 0.8), []);
  const sphereGeometry = useMemo(() => new THREE.SphereGeometry(0.5, 16, 16), []);
  const caneGeometry = useMemo(() => new THREE.CylinderGeometry(0.15, 0.15, 1.2, 8), []);

  const data = useMemo(() => new Array(count).fill(0).map(() => {
    const chaosPos = new THREE.Vector3((Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60);
    const y = Math.random() * CONFIG.tree.height - CONFIG.tree.height / 2;
    const radius = (CONFIG.tree.radius * (1 - (y + CONFIG.tree.height / 2) / CONFIG.tree.height)) * 0.95;
    const theta = Math.random() * Math.PI * 2;
    const type = Math.floor(Math.random() * 3);
    const color = type === 2
      ? (Math.random() > 0.5 ? CONFIG.colors.red : CONFIG.colors.white)
      : CONFIG.colors.giftColors[Math.floor(Math.random() * CONFIG.colors.giftColors.length)];
    const scale = type === 0 ? 0.8 + Math.random() * 0.4 : type === 1 ? 0.6 + Math.random() * 0.4 : 0.7 + Math.random() * 0.3;
    return {
      type, color, scale, chaosPos,
      targetPos: new THREE.Vector3(radius * Math.cos(theta), y, radius * Math.sin(theta)),
      currentPos: chaosPos.clone(),
      chaosRotation: new THREE.Euler(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI),
      rotationSpeed: { x: (Math.random() - 0.5) * 2, y: (Math.random() - 0.5) * 2, z: (Math.random() - 0.5) * 2 },
    };
  }), [count, boxGeometry, sphereGeometry, caneGeometry]);

  useFrame((_, delta) => {
    if (!groupRef.current) return;
    const formed = state === 'FORMED';
    groupRef.current.children.forEach((child, i) => {
      const item = data[i];
      const target = formed ? item.targetPos : item.chaosPos;
      item.currentPos.lerp(target, delta * 1.5);
      child.position.copy(item.currentPos);
      child.rotation.x += delta * item.rotationSpeed.x;
      child.rotation.y += delta * item.rotationSpeed.y;
      child.rotation.z += delta * item.rotationSpeed.z;
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((item, i) => (
        <mesh key={i} scale={[item.scale, item.scale, item.scale]}
          geometry={item.type === 0 ? boxGeometry : item.type === 1 ? sphereGeometry : caneGeometry}
          rotation={item.chaosRotation}>
          <meshStandardMaterial color={item.color} roughness={0.3} metalness={0.4} emissive={item.color} emissiveIntensity={0.2} />
        </mesh>
      ))}
    </group>
  );
}

function FairyLights({ state }: { state: TreeAction }) {
  const count = CONFIG.counts.lights;
  const groupRef = useRef<THREE.Group>(null);
  const geometry = useMemo(() => new THREE.SphereGeometry(0.8, 8, 8), []);
  const data = useMemo(() => new Array(count).fill(0).map(() => {
    const chaosPos = new THREE.Vector3((Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60);
    const y = Math.random() * CONFIG.tree.height - CONFIG.tree.height / 2;
    const radius = (CONFIG.tree.radius * (1 - (y + CONFIG.tree.height / 2) / CONFIG.tree.height)) + 0.3;
    const theta = Math.random() * Math.PI * 2;
    return {
      chaosPos,
      targetPos: new THREE.Vector3(radius * Math.cos(theta), y, radius * Math.sin(theta)),
      color: CONFIG.colors.lights[Math.floor(Math.random() * CONFIG.colors.lights.length)],
      speed: 2 + Math.random() * 3,
      currentPos: chaosPos.clone(),
      timeOffset: Math.random() * 100,
    };
  }), [count]);

  useFrame((stateObj, delta) => {
    if (!groupRef.current) return;
    const formed = state === 'FORMED';
    const time = stateObj.clock.elapsedTime;
    groupRef.current.children.forEach((child, i) => {
      const item = data[i];
      item.currentPos.lerp(formed ? item.targetPos : item.chaosPos, delta * 2);
      child.position.copy(item.currentPos);
      const intensity = (Math.sin(time * item.speed + item.timeOffset) + 1) / 2;
      const material = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
      if (material) material.emissiveIntensity = formed ? 3 + intensity * 4 : 0;
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((item, i) => (
        <mesh key={i} scale={[0.15, 0.15, 0.15]} geometry={geometry}>
          <meshStandardMaterial color={item.color} emissive={item.color} emissiveIntensity={0} toneMapped={false} />
        </mesh>
      ))}
    </group>
  );
}

function TopStar({ state }: { state: TreeAction }) {
  const groupRef = useRef<THREE.Group>(null);
  const starGeometry = useMemo(() => {
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i += 1) {
      const radius = i % 2 === 0 ? 1.3 : 0.7;
      const angle = (i / 10) * Math.PI * 2 - Math.PI / 2;
      if (i === 0) shape.moveTo(radius * Math.cos(angle), radius * Math.sin(angle));
      else shape.lineTo(radius * Math.cos(angle), radius * Math.sin(angle));
    }
    shape.closePath();
    return new THREE.ExtrudeGeometry(shape, { depth: 0.4, bevelEnabled: true, bevelThickness: 0.1, bevelSize: 0.1, bevelSegments: 3 });
  }, []);
  const material = useMemo(() => new THREE.MeshStandardMaterial({
    color: CONFIG.colors.gold, emissive: CONFIG.colors.gold, emissiveIntensity: 1.5, roughness: 0.1, metalness: 1,
  }), []);

  useFrame((_, delta) => {
    if (!groupRef.current) return;
    groupRef.current.rotation.y += delta * 0.5;
    const target = state === 'FORMED' ? 1 : 0;
    groupRef.current.scale.lerp(new THREE.Vector3(target, target, target), delta * 3);
  });

  return (
    <group ref={groupRef} position={[0, CONFIG.tree.height / 2 + 1.8, 0]}>
      <Float speed={2} rotationIntensity={0.2} floatIntensity={0.2}>
        <mesh geometry={starGeometry} material={material} />
      </Float>
    </group>
  );
}

/**
 * 手势「虚拟光标点选」：在 Canvas 内用 raycaster 从相机按光标位置发射射线，
 * 命中带 userData.photo 的照片挂饰时触发 onSelectPhoto。
 * cursor / pickSeq 用 ref 传入（每帧变化，不能走 state 否则触发重渲染）。
 */
function GesturePicker({ cursor, pickSeq, onSelectPhoto }: {
  cursor: React.MutableRefObject<{ x: number; y: number; visible: boolean }>;
  pickSeq: React.MutableRefObject<number>;
  onSelectPhoto: (photo: PhotoSource) => void;
}) {
  const { camera, scene, raycaster } = useThree();
  const lastPick = useRef(0);
  useFrame(() => {
    if (pickSeq.current === lastPick.current) return;
    lastPick.current = pickSeq.current;
    const c = cursor.current;
    if (!c.visible) return;
    // 光标是屏幕归一化坐标（左上 0,0 → 右下 1,1），转成 NDC（中心 0，右下 -1/-1）
    const ndc = new THREE.Vector2(c.x * 2 - 1, -(c.y * 2 - 1));
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(scene.children, true);
    for (const hit of hits) {
      const photo = hit.object.userData?.photo as PhotoSource | undefined;
      if (photo) {
        onSelectPhoto(photo);
        break;
      }
    }
  });
  return null;
}

function Experience({ sceneState, rotationSpeed, photos, onSelectPhoto, gestureCursor, gesturePickSeq }: {
  sceneState: TreeAction;
  rotationSpeed: number;
  photos: PhotoSource[];
  onSelectPhoto: (photo: PhotoSource) => void;
  gestureCursor: React.MutableRefObject<{ x: number; y: number; visible: boolean }>;
  gesturePickSeq: React.MutableRefObject<number>;
}) {
  const controlsRef = useRef<any>(null);
  useFrame(() => {
    if (controlsRef.current) {
      controlsRef.current.setAzimuthalAngle(controlsRef.current.getAzimuthalAngle() + rotationSpeed);
      controlsRef.current.update();
    }
  });

  const photoKey = photos.map((photo) => photo.id).join('|');

  return (
    <>
      <PerspectiveCamera makeDefault position={[0, 8, 60]} fov={45} />
      <GesturePicker cursor={gestureCursor} pickSeq={gesturePickSeq} onSelectPhoto={onSelectPhoto} />
      <OrbitControls ref={controlsRef} enablePan={false} enableZoom={true}
        minDistance={30} maxDistance={120}
        autoRotate={rotationSpeed === 0 && sceneState === 'FORMED'} autoRotateSpeed={0.3}
        maxPolarAngle={Math.PI / 1.7} />

      <color attach="background" args={['#020604']} />
      <Stars radius={100} depth={50} count={5000} factor={4} saturation={0} fade speed={1} />
      <hemisphereLight args={['#20402f', '#010203', 0.6]} />
      <ambientLight intensity={0.4} color="#003311" />
      <pointLight position={[30, 30, 30]} intensity={100} color={CONFIG.colors.warmLight} />
      <pointLight position={[-30, 10, -30]} intensity={50} color={CONFIG.colors.gold} />
      <pointLight position={[0, -20, 10]} intensity={30} color="#ffffff" />
      <directionalLight position={[10, 25, 20]} intensity={1.4} color="#fff4d0" />

      <group position={[0, -6, 0]}>
        <Foliage state={sceneState} />
        <Suspense key={photoKey} fallback={null}>
          <PhotoOrnaments state={sceneState} photos={photos} onSelect={onSelectPhoto} />
          <ChristmasElements state={sceneState} />
          <FairyLights state={sceneState} />
          <TopStar state={sceneState} />
        </Suspense>
        <Sparkles count={600} scale={50} size={8} speed={0.4} opacity={0.4} color={CONFIG.colors.silver} />
      </group>

      <EffectComposer>
        <Bloom luminanceThreshold={0.8} luminanceSmoothing={0.1} intensity={1.5} radius={0.5} mipmapBlur />
        <Vignette eskil={false} offset={0.1} darkness={1.2} />
      </EffectComposer>
    </>
  );
}

export default function App() {
  const [sceneState, setSceneState] = useState<TreeAction>('CHAOS');
  const [rotationSpeed, setRotationSpeed] = useState(0);
  const [photos, setPhotos] = useState<PhotoSource[]>(SAMPLE_PHOTOS);
  const [folderLabel, setFolderLabel] = useState('');
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState('');
  const [gestureEnabled, setGestureEnabled] = useState(false);
  const [debug, setDebug] = useState(false);
  const [selectedPhoto, setSelectedPhoto] = useState<PhotoSource | null>(null);
  const gestureCursor = useRef({ x: 0.5, y: 0.5, visible: false });
  const gesturePickSeq = useRef(0);
  const cursorDomRef = useRef<HTMLDivElement>(null);

  const handleGestureCursor = (x: number, y: number, visible: boolean) => {
    gestureCursor.current.x = x;
    gestureCursor.current.y = y;
    gestureCursor.current.visible = visible;
    // 光标位置每帧变，直接改 DOM，避免 60fps 触发 React 重渲染
    const el = cursorDomRef.current;
    if (el) {
      el.style.transform = `translate(${x * 100}vw, ${y * 100}vh)`;
      el.style.opacity = visible ? '1' : '0';
    }
  };
  const handleGesturePick = () => { gesturePickSeq.current += 1; };

  useEffect(() => {
    if (!selectedPhoto) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedPhoto(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedPhoto]);

  const gesture = useGestureControl({
    enabled: gestureEnabled,
    debug,
    onAction: setSceneState,
    onRotate: setRotationSpeed,
    onCursor: handleGestureCursor,
    onPick: handleGesturePick,
  });

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const openFolder = async () => {
    if (loading) return;
    setLoading(true);
    setToast(t('loading'));
    try {
      const result = await loadPhotosFromFolder((done, total) => {
        setToast(`${t('loading')} ${done}/${total}`);
      });
      if (!result) {
        setToast('');
        return;
      }
      if (!result.photos.length) {
        setToast(t('noPhotos'));
        return;
      }
      setPhotos(result.photos);
      setFolderLabel(result.label);
      setSceneState('FORMED');
      setToast(`${t('photosFrom')} ${result.label} · ${result.photos.length}${result.skipped ? ` (+${result.skipped})` : ''}`);
    } catch {
      setToast(t('folderError'));
    } finally {
      setLoading(false);
    }
  };

  const restore = () => {
    setPhotos(SAMPLE_PHOTOS);
    setFolderLabel('');
    setSceneState('FORMED');
    setToast(t('photosDefault'));
  };

  return (
    <div className="tree-root">
      <div className="tree-canvas">
        <Canvas dpr={[1, 2]} gl={{ toneMapping: THREE.ReinhardToneMapping }} shadows>
          <Experience sceneState={sceneState} rotationSpeed={rotationSpeed} photos={photos}
            onSelectPhoto={setSelectedPhoto} gestureCursor={gestureCursor} gesturePickSeq={gesturePickSeq} />
        </Canvas>
      </div>

      {gestureEnabled && (
        <div ref={cursorDomRef} className="tree-gesture-cursor" aria-hidden="true">
          <span className="tree-gesture-cursor-ring" />
          <span className="tree-gesture-cursor-dot" />
        </div>
      )}

      {selectedPhoto && (
        <div className="tree-lightbox" role="dialog" aria-modal="true" aria-label={t('photoView')}
          onClick={() => setSelectedPhoto(null)}>
          <button type="button" className="tree-lightbox-close" onClick={() => setSelectedPhoto(null)}
            aria-label={t('close')}>×</button>
          <figure className="tree-lightbox-figure" onClick={(event) => event.stopPropagation()}>
            <img src={selectedPhoto.url} alt={selectedPhoto.name} className="tree-lightbox-img" />
            <figcaption className="tree-lightbox-caption">
              {selectedPhoto.name}
              <span className="tree-lightbox-tip">{t('photoViewTip')}</span>
            </figcaption>
          </figure>
        </div>
      )}

      {gestureEnabled && (
        <>
          <video ref={gesture.videoRef} className={debug ? 'gesture-video debug' : 'gesture-video'} playsInline muted autoPlay />
          <canvas ref={gesture.canvasRef} className={debug ? 'gesture-canvas debug' : 'gesture-canvas'} />
        </>
      )}

      <header className="tree-header">
        <div className="tree-title">
          <span className="tree-title-main">{t('title')}</span>
          <span className="tree-dot">·</span>
          <span className="tree-title-sub">{folderLabel || t('subtitle')}</span>
        </div>
        <span className="tree-hint">{t('admin')}</span>
      </header>

      {toast && <div className="tree-toast">{toast}</div>}
      {gesture.status && <div className="tree-gesture-status">{gesture.status}</div>}

      <div className="tree-stats">
        <div className="tree-stat">
          <span className="tree-stat-label">{t('memories')}</span>
          <span className="tree-stat-value">{photos.length} <span className="tree-stat-unit">POLAROIDS</span></span>
        </div>
        <div className="tree-stat">
          <span className="tree-stat-label">{t('foliage')}</span>
          <span className="tree-stat-value">{(CONFIG.counts.foliage / 1000).toFixed(0)}K <span className="tree-stat-unit">NEEDLES</span></span>
        </div>
      </div>

      <div className="tree-toolbar">
        <button type="button" className="tree-btn subtle" onClick={openFolder} disabled={loading}>
          <span aria-hidden="true">📁</span> {t('openFolder')}
        </button>
        {folderLabel && (
          <button type="button" className="tree-btn subtle" onClick={restore}>{t('restore')}</button>
        )}
        <button type="button" className={`tree-btn subtle ${gestureEnabled ? 'active' : ''}`}
          onClick={() => setGestureEnabled((value) => !value)} title={t('gestureHint')}>
          <span aria-hidden="true">✋</span> {t('gesture')}
        </button>
        {gestureEnabled && (
          <button type="button" className="tree-btn subtle" onClick={() => setDebug((value) => !value)}>
            {debug ? t('hideDebug') : t('debug')}
          </button>
        )}
        <button type="button" className="tree-btn primary"
          onClick={() => setSceneState((value) => value === 'CHAOS' ? 'FORMED' : 'CHAOS')}>
          {sceneState === 'CHAOS' ? t('assemble') : t('disperse')}
        </button>
      </div>
    </div>
  );
}
