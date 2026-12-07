/**
 * 可选手势控制：wasm + 模型随插件本地打包，开启时从插件目录加载，不依赖任何外网/CDN。
 * 关闭手势时整个 tasks-vision chunk 都不会被加载，圣诞树本体完全离线可用。
 *
 * 资源位于 public/mediapipe/，构建后落到 dist/mediapipe/。路径用 import.meta.url
 * 解析成绝对 URL：dev 模式指向 Vite 的 public 根，构建后指向 dist/assets 的同级目录，
 * 同时兼容 OTools 的 otools-plugin:// 自定义 scheme 与浏览器预览。
 */
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';

export type TreeAction = 'CHAOS' | 'FORMED';

// import.meta.url 指向本模块 chunk（dev: /src/gesture.ts；build: /assets/gesture-vision-*.js）。
// ../mediapipe 相对该 chunk 解析：dev 得到 /mediapipe，build 得到 /mediapipe（都在根）。
const MEDIAPIPE_BASE = new URL('../mediapipe/', import.meta.url).href.replace(/\/$/, '');
const WASM_BASE = `${MEDIAPIPE_BASE}/wasm`;
const MODEL_URL = `${MEDIAPIPE_BASE}/gesture_recognizer.task`;

interface Options {
  enabled: boolean;
  debug: boolean;
  onAction: (action: TreeAction) => void;
  onRotate: (speed: number) => void;
  /** 食指指尖屏幕归一化坐标（已做镜像修正，左上 0,0 → 右下 1,1），visible 表示是否有手 */
  onCursor: (x: number, y: number, visible: boolean) => void;
  /** 食指伸出（Pointing_Up）的上升沿：这一帧触发一次「点选」 */
  onPick: () => void;
}

interface Recognizer {
  recognizeForVideo: (video: HTMLVideoElement, ts: number) => any;
  close?: () => void;
}

interface DrawingUtilsCtor {
  new (ctx: CanvasRenderingContext2D): {
    drawConnectors: (landmarks: any, connections: any, style: { color: string; lineWidth: number }) => void;
    drawLandmarks: (landmarks: any, style: { color: string; lineWidth: number }) => void;
  };
}

/**
 * OTools 宿主会给插件 webview 注入 Node 兼容层（noder）：全局 `process.versions.node = "20.0.0-tauri"`。
 * MediaPipe 的 wasm 胶水据此误判为 Node 环境，改走 `require("node:fs")` 读 wasm，被 noder 的
 * fs 权限系统拒绝（插件默认未声明 fs）→ 初始化失败。
 *
 * 这里在 MediaPipe 初始化期间临时把 process 伪装成浏览器环境，让胶水走 fetch 加载同源 wasm，
 * 初始化完成后原样恢复。不删 process（noder 其它能力仍依赖它），只改胶水判断用到的两个字段。
 */
async function createRecognizerAsBrowser(
  vision: typeof import('@mediapipe/tasks-vision'),
  fileset: Awaited<ReturnType<typeof import('@mediapipe/tasks-vision')['FilesetResolver']['forVisionTasks']>>,
  delegate: 'GPU' | 'CPU',
): Promise<Recognizer> {
  type Proc = { versions?: Record<string, unknown>; type?: string };
  const proc = (globalThis as any).process as Proc | undefined;
  if (!proc || !proc.versions || typeof proc.versions.node === 'undefined') {
    return vision.GestureRecognizer.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'VIDEO',
      numHands: 1,
    }) as Promise<Recognizer>;
  }
  const savedNode = proc.versions.node;
  const savedType = proc.type;
  try {
    delete proc.versions.node;
    (proc as any).type = 'renderer';
    return await vision.GestureRecognizer.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'VIDEO',
      numHands: 1,
    }) as Recognizer;
  } finally {
    proc.versions.node = savedNode;
    if (typeof savedType === 'undefined') delete (proc as any).type;
    else (proc as any).type = savedType;
  }
}

export function useGestureControl({ enabled, debug, onAction, onRotate, onCursor, onPick }: Options) {
  const [status, setStatus] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const actionRef = useRef(onAction);
  const rotateRef = useRef(onRotate);
  const cursorRef = useRef(onCursor);
  const pickRef = useRef(onPick);
  const statusRef = useRef('');
  actionRef.current = onAction;
  rotateRef.current = onRotate;
  cursorRef.current = onCursor;
  pickRef.current = onPick;

  const updateStatus = (next: string) => {
    if (statusRef.current !== next) {
      statusRef.current = next;
      setStatus(next);
    }
  };

  useEffect(() => {
    if (!enabled) {
      updateStatus('');
      rotateRef.current(0);
      cursorRef.current(0, 0, false);
      return;
    }

    let cancelled = false;
    let frame = 0;
    let stream: MediaStream | null = null;
    let recognizer: Recognizer | null = null;
    let DrawingUtilsCtorRef: DrawingUtilsCtor | null = null;
    let handConnections: any = null;
    let lastTimestamp = 0;
    let wasPointing = false;

    const setup = async () => {
      const fail = (stage: string, err: unknown) => {
        const raw = err instanceof Error ? err.message : String(err);
        const detail = (raw || 'unknown').replace(/\s+/g, ' ').slice(0, 96);
        updateStatus(`手势失败 · ${stage}: ${detail}`);
      };
      try {
        updateStatus('手势 · 加载识别模块…');
        const vision = await import('@mediapipe/tasks-vision');
        if (cancelled) return;
        DrawingUtilsCtorRef = vision.DrawingUtils as DrawingUtilsCtor;
        handConnections = vision.GestureRecognizer.HAND_CONNECTIONS;

        // 自检：确认三个本地资源在自定义 scheme 下能被 fetch 读取。
        // MediaPipe 用 fetch 加载 wasm/模型，自定义 scheme 的 CORS/MIME 问题都会在此暴露。
        for (const [label, url] of [
          ['wasm-js', `${WASM_BASE}/vision_wasm_internal.js`],
          ['wasm-bin', `${WASM_BASE}/vision_wasm_internal.wasm`],
          ['model', MODEL_URL],
        ] as const) {
          try {
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            await resp.arrayBuffer();
          } catch (err) {
            fail(label, err);
            return;
          }
          if (cancelled) return;
        }

        updateStatus('手势 · 初始化模型…');
        // forVisionTasks 只是拼路径（内部 SIMD 探测不读文件），不需要伪装 process。
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_BASE);
        // GPU delegate 在部分 webview/无独显环境会初始化失败，自动回退 CPU。
        try {
          recognizer = await createRecognizerAsBrowser(vision, fileset, 'GPU');
        } catch {
          recognizer = await createRecognizerAsBrowser(vision, fileset, 'CPU');
        }
        if (cancelled) return;

        updateStatus('手势 · 请求摄像头…');
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        updateStatus(t('gestureStatus'));
        predict();
      } catch (err) {
        fail('加载', err);
      }
    };

    const predict = () => {
      if (cancelled || !recognizer || !videoRef.current) return;
      const video = videoRef.current;
      if (video.videoWidth > 0) {
        try {
          lastTimestamp = Math.max(Date.now(), lastTimestamp + 1);
          const results = recognizer.recognizeForVideo(video, lastTimestamp);
          const canvas = canvasRef.current;
          const ctx = canvas?.getContext('2d');
          if (ctx && canvas) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            if (debug && results.landmarks?.length && DrawingUtilsCtorRef) {
              const drawing = new DrawingUtilsCtorRef(ctx);
              for (const landmarks of results.landmarks) {
                drawing.drawConnectors(landmarks, handConnections, { color: '#FFD700', lineWidth: 2 });
                drawing.drawLandmarks(landmarks, { color: '#D32F2F', lineWidth: 1 });
              }
            }
          }
          const gesture = results.gestures?.[0]?.[0];
          if (gesture && gesture.score > 0.4) {
            if (gesture.categoryName === 'Open_Palm') actionRef.current('CHAOS');
            if (gesture.categoryName === 'Closed_Fist') actionRef.current('FORMED');
          }

          // 虚拟光标：用食指指尖（landmark 8）映射到屏幕。摄像头画面在 UI 上镜像显示，
          // 所以 x 取 (1 - x) 才与用户看到的手同向；y 直接用（图像坐标 y 向下，屏幕也向下）。
          const handForCursor = results.landmarks?.[0];
          const tip = handForCursor?.[8];
          if (tip) {
            cursorRef.current(1 - tip.x, tip.y, true);
          } else {
            cursorRef.current(0, 0, false);
          }

          // 「点选」= 食指伸出（Pointing_Up）的上升沿，只在从非指向变为指向的那一帧触发一次，
          // 避免持续指向时每帧都放大。复位条件为手势变为其它类别或无手势。
          const pointing = !!gesture && gesture.score > 0.5 && gesture.categoryName === 'Pointing_Up';
          if (pointing && !wasPointing) pickRef.current();
          wasPointing = pointing;

          // 旋转用「掌心 5 点平均」而非手腕（landmarks[0]）：手腕位置稳定、x 幅度小，
          // 恒速映射下几乎转不动；掌心移动幅度更大。系数调大、阈值调小，去掉死区。
          const hand = results.landmarks?.[0];
          if (hand && hand.length >= 17) {
            const palmX = (
              hand[0].x + hand[5].x + hand[9].x + hand[13].x + hand[17].x
            ) / 5;
            // 摄像头画面在 UI 上镜像显示（scaleX(-1)），landmark 来自未镜像的原始帧，
            // 所以水平方向取反才跟手：手往视图右移 → palmX 变小 → 取反后树跟着往右转。
            // 这是「每帧累加角度」，60fps 下 0.02 rad/frame ≈ 1.2 rad/s 已是舒适速度。
            // 掌心偏离中心最多约 0.3，系数 0.12 → 峰值 0.036 rad/frame，再限幅到 ±0.03。
            const raw = (palmX - 0.5) * 0.12;
            const speed = Math.max(-0.03, Math.min(0.03, raw));
            rotateRef.current(Math.abs(speed) > 0.004 ? speed : 0);
          } else {
            rotateRef.current(0);
          }
        } catch {
          // 单帧识别失败不中断循环
        }
      }
      frame = requestAnimationFrame(predict);
    };

    void setup();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      recognizer?.close?.();
      rotateRef.current(0);
      cursorRef.current(0, 0, false);
    };
  }, [enabled, debug]);

  return { status, videoRef, canvasRef };
}
