/**
 * 可选手势控制：从 CDN 按需加载 MediaPipe 模型（不会阻塞圣诞树本体）。
 * 关闭手势时整个 tasks-vision chunk 都不会被下载，插件本体完全离线可用。
 */
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';

export type TreeAction = 'CHAOS' | 'FORMED';

interface Options {
  enabled: boolean;
  debug: boolean;
  onAction: (action: TreeAction) => void;
  onRotate: (speed: number) => void;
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

export function useGestureControl({ enabled, debug, onAction, onRotate }: Options) {
  const [status, setStatus] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const actionRef = useRef(onAction);
  const rotateRef = useRef(onRotate);
  const statusRef = useRef('');
  actionRef.current = onAction;
  rotateRef.current = onRotate;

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
      return;
    }

    let cancelled = false;
    let frame = 0;
    let stream: MediaStream | null = null;
    let recognizer: Recognizer | null = null;
    let DrawingUtilsCtorRef: DrawingUtilsCtor | null = null;
    let handConnections: any = null;
    let lastTimestamp = 0;

    const setup = async () => {
      updateStatus(t('gestureLoading'));
      try {
        const vision = await import('@mediapipe/tasks-vision');
        if (cancelled) return;
        DrawingUtilsCtorRef = vision.DrawingUtils as DrawingUtilsCtor;
        handConnections = vision.GestureRecognizer.HAND_CONNECTIONS;
        const fileset = await vision.FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm',
        );
        if (cancelled) return;
        recognizer = (await vision.GestureRecognizer.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath:
              'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numHands: 1,
        })) as Recognizer;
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
      } catch {
        updateStatus(t('gestureError'));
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
          const landmark = results.landmarks?.[0]?.[0];
          if (landmark) {
            const speed = (0.5 - landmark.x) * 0.15;
            rotateRef.current(Math.abs(speed) > 0.01 ? speed : 0);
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
    };
  }, [enabled, debug]);

  return { status, videoRef, canvasRef };
}
