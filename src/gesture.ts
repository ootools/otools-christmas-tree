/**
 * 手势控制（HandLandmarker 21 点骨骼版，移植自 Vita0519/ChristmasTree）。
 * wasm + hand_landmarker.task 模型随插件本地打包，开启时从插件目录加载，不依赖外网。
 * 关闭手势时整个 tasks-vision chunk 都不会被下载，圣诞树本体完全离线可用。
 *
 * 手势判定（照搬新源，基于骨骼几何而非分类模型）：
 *  - 握拳 (≥3 指尖折回到掌指关节，连续 3 帧确认) → 聚合 TREE
 *  - 张手 (非握拳非捏合) → 散开 SCATTER（此后挥手可惯性旋转）
 *  - 捏合 (拇指尖 4 与食指尖 8 距离 < 0.10，松开阈值 0.16 迟滞；其余手指伸开，
 *    避免握拳时拇指食指相贴被误判) → 抓取照片放大 ZOOM
 *  - 挥动 (掌心位移 + 速度) → 快速甩动注入惯性旋转，慢速回手复位被忽略
 *
 * 资源位于 public/mediapipe/，构建后落到 dist/mediapipe/。路径用 import.meta.url
 * 解析成绝对 URL，兼容 OTools 的 otools-plugin:// scheme 与浏览器预览。
 */
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';
import { TreeState, type TreeStateValue } from './treeScene';

const MEDIAPIPE_BASE = new URL('../mediapipe/', import.meta.url).href.replace(/\/$/, '');
const WASM_BASE = `${MEDIAPIPE_BASE}/wasm`;
const MODEL_URL = `${MEDIAPIPE_BASE}/hand_landmarker.task`;

export type HandGesture = TreeStateValue;

interface Options {
  enabled: boolean;
  debug: boolean;
  onGesture: (gesture: HandGesture) => void;
  /** 掌心位移增量（归一化坐标）+ 速度（归一化坐标/秒），用于甩动惯性旋转 */
  onSwipe: (dx: number, dy: number, speed: number) => void;
}

interface NormalizedLandmark {
  x: number;
  y: number;
  z: number;
}

interface Landmarker {
  detectForVideo: (video: HTMLVideoElement, ts: number) => { landmarks?: NormalizedLandmark[][] };
  close?: () => void;
}

interface DrawingUtilsCtor {
  new (ctx: CanvasRenderingContext2D): {
    drawConnectors: (landmarks: any, connections: any, style: { color: string; lineWidth: number }) => void;
    drawLandmarks: (landmarks: any, style: { color: string; lineWidth: number }) => void;
  };
}

/** 21 点手部骨骼连线（MediaPipe HAND_CONNECTIONS） */
const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

/**
 * OTools 宿主注入 Node 兼容层（noder）：全局 process.versions.node = "20.0.0-tauri"。
 * MediaPipe wasm 胶水据此误判为 Node，走 require("node:fs") 读 wasm，被 noder fs 权限拒绝。
 * 初始化期间临时把 process 伪装成浏览器，完成后恢复。
 */
async function createLandmarkerAsBrowser(
  vision: typeof import('@mediapipe/tasks-vision'),
  fileset: Awaited<ReturnType<typeof import('@mediapipe/tasks-vision')['FilesetResolver']['forVisionTasks']>>,
  delegate: 'GPU' | 'CPU',
): Promise<Landmarker> {
  type Proc = { versions?: Record<string, unknown>; type?: string };
  const proc = (globalThis as any).process as Proc | undefined;
  const build = () => vision.HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: 'VIDEO',
    numHands: 1,
  }) as unknown as Promise<Landmarker>;
  if (!proc || !proc.versions || typeof proc.versions.node === 'undefined') {
    return build();
  }
  const savedNode = proc.versions.node;
  const savedType = proc.type;
  try {
    delete proc.versions.node;
    (proc as any).type = 'renderer';
    return await build();
  } finally {
    proc.versions.node = savedNode;
    if (typeof savedType === 'undefined') delete (proc as any).type;
    else (proc as any).type = savedType;
  }
}

function classifyGesture(
  landmarks: NormalizedLandmark[],
  previous: HandGesture | null,
): { gesture: HandGesture; palmX: number; palmY: number } {
  const wrist = landmarks[0];
  const palmX = 1 - (wrist.x + landmarks[9].x) / 2; // 镜像 X
  const palmY = (wrist.y + landmarks[9].y) / 2;

  // 握拳：用「手内相对判据」而非指尖到手腕的绝对距离。
  // 绝对距离阈值（旧版 <0.28）在挥手旋转时会误判：手掌侧转/忽远忽近时透视投影
  // 让指尖靠近手腕，凑够 2 根就成了握拳。相对判据比较"指尖 vs 掌指关节(MCP)到手腕
  // 的距离"，手掌缩放/侧转会同时缩放两者，比例基本不变，从根上抗透视干扰。
  // 手指伸直时 tip 明显远于 MCP（约 2~3 倍）；蜷曲时 tip 折回、接近 MCP。
  const curlPairs: [number, number][] = [[8, 5], [12, 9], [16, 13], [20, 17]];
  let folded = 0;
  for (const [tip, mcp] of curlPairs) {
    const tipDist = Math.hypot(landmarks[tip].x - wrist.x, landmarks[tip].y - wrist.y);
    const mcpDist = Math.hypot(landmarks[mcp].x - wrist.x, landmarks[mcp].y - wrist.y);
    if (mcpDist > 0.001 && tipDist < mcpDist * 1.15) folded += 1;
  }
  // 4 指中至少 3 根蜷曲才算握拳（旧版 >=2 太松，挥手时容易凑够 2 根）。
  const isFist = folded >= 3;
  const wasPinching = previous === TreeState.ZOOM;

  // 捏合迟滞：进入 0.10（略放宽，弱光/侧身时也捏得到），捏住后放宽到 0.16 才算松开。
  // 关键：只有其余手指是伸开的时候才算「捏合抓照片」；握拳时拇指和食指
  // 往往也贴在一起，若先判捏合就会把「聚合」误判成「抓取放大」。
  const dPinch = Math.hypot(landmarks[4].x - landmarks[8].x, landmarks[4].y - landmarks[8].y);
  const isPinch = folded <= 1 && dPinch < (wasPinching ? 0.16 : 0.10);

  let gesture: HandGesture;
  if (isFist) gesture = TreeState.TREE;
  else if (isPinch) gesture = TreeState.ZOOM;
  else gesture = TreeState.SCATTER;
  return { gesture, palmX, palmY };
}

export function useHandGesture({ enabled, debug, onGesture, onSwipe }: Options) {
  const [status, setStatus] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gestureRef = useRef(onGesture);
  const swipeRef = useRef(onSwipe);
  const statusRef = useRef('');
  gestureRef.current = onGesture;
  swipeRef.current = onSwipe;

  const updateStatus = (next: string) => {
    if (statusRef.current !== next) {
      statusRef.current = next;
      setStatus(next);
    }
  };

  useEffect(() => {
    if (!enabled) {
      updateStatus('');
      return;
    }

    let cancelled = false;
    let frame = 0;
    let stream: MediaStream | null = null;
    let landmarker: Landmarker | null = null;
    let DrawingUtilsCtorRef: DrawingUtilsCtor | null = null;
    let lastHandPos = { x: 0, y: 0 };
    let hasLast = false;
    let lastGesture: HandGesture | null = null;
    let lastVideoTime = -1;
    let lastPredictTime = 0;
    let lastSwipeTime = 0;
    let fistFrames = 0; // 握拳连续帧计数，过滤挥手侧转的单帧误判
    const FIST_CONFIRM_FRAMES = 3;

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

        // 资源自检：自定义 scheme 下 fetch wasm/模型，暴露 CORS/MIME 问题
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
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_BASE);
        try {
          landmarker = await createLandmarkerAsBrowser(vision, fileset, 'GPU');
        } catch {
          landmarker = await createLandmarkerAsBrowser(vision, fileset, 'CPU');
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
      if (cancelled || !landmarker || !videoRef.current) {
        frame = requestAnimationFrame(predict);
        return;
      }
      const video = videoRef.current;
      const now = performance.now();
      // 20fps 节流（照搬新源 PREDICTION_INTERVAL=50）
      if (video.videoWidth > 0 && video.currentTime !== lastVideoTime && now - lastPredictTime > 50) {
        lastVideoTime = video.currentTime;
        lastPredictTime = now;
        try {
          let ts = now;
          ts = Math.max(ts, (predict as any)._lastTs ? (predict as any)._lastTs + 1 : 0);
          (predict as any)._lastTs = ts;
          const result = landmarker.detectForVideo(video, ts);
          const canvas = canvasRef.current;
          const ctx = canvas?.getContext('2d');
          const hand = result.landmarks?.[0];

          if (ctx && canvas) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            if (debug && hand && DrawingUtilsCtorRef) {
              const drawing = new DrawingUtilsCtorRef(ctx);
              drawing.drawConnectors(hand, HAND_CONNECTIONS, { color: '#FFD700', lineWidth: 2 });
              drawing.drawLandmarks(hand, { color: '#D32F2F', lineWidth: 1 });
            }
          }

          if (hand) {
            const { gesture: raw, palmX, palmY } = classifyGesture(hand, lastGesture);
            // 握拳需连续多帧确认：挥手旋转时手掌侧转会被瞬间判成握拳，
            // 单帧误判直接上报会导致滚动中突然收缩。连续 N 帧才认。
            let gesture = raw;
            if (raw === TreeState.TREE) {
              fistFrames += 1;
              if (fistFrames < FIST_CONFIRM_FRAMES) gesture = lastGesture ?? TreeState.SCATTER;
            } else {
              fistFrames = 0;
            }
            // 状态变化时才上报（捏合持续时只进一次 ZOOM，不重复选照片）
            if (gesture !== lastGesture) {
              gestureRef.current(gesture);
              lastGesture = gesture;
            }
            // 挥动增量 + 速度：场景端据此区分「甩动」与「回手复位」。
            // 速度用真实时间间隔计算，避免预测节流抖动导致快慢误判。
            if (hasLast) {
              const dx = palmX - lastHandPos.x;
              const dy = palmY - lastHandPos.y;
              const dt = lastSwipeTime > 0 ? (now - lastSwipeTime) / 1000 : 0.05;
              const speed = Math.hypot(dx, dy) / Math.max(dt, 0.001);
              swipeRef.current(dx, dy, speed);
            }
            lastHandPos = { x: palmX, y: palmY };
            lastSwipeTime = now;
            hasLast = true;
          } else {
            hasLast = false;
            lastGesture = null;
            fistFrames = 0;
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
      landmarker?.close?.();
    };
  }, [enabled, debug]);

  return { status, videoRef, canvasRef };
}
