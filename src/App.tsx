/**
 * 圣诞记忆树 · OTools 插件版
 * 场景核心移植自 https://github.com/Vita0519/ChristmasTree （原生 Three.js 三态机）
 * OTools 适配：
 *  - 照片来源改为「打开本机相册文件夹」，不再依赖内置示例照片；
 *  - 手势识别改为按需开启、模型与 wasm 本地打包，离线可用；
 *  - 保留 OTools 面板风格的工具栏、状态提示与中英双语。
 */
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';
import { createTreeAudio } from './audio';
import { loadPhotosFromFolder, type PhotoSource } from './photos';
import { useHandGesture } from './gesture';
import { createTreeScene, TreeState, type TreeSceneHandle, type TreeStateValue } from './treeScene';

export default function App() {
  const canvasRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<TreeSceneHandle | null>(null);
  const sceneStateRef = useRef<TreeStateValue>(TreeState.TREE);
  const hasPhotosRef = useRef(false);
  const audioRef = useRef<ReturnType<typeof createTreeAudio> | null>(null);
  // 聚焦保持：松手后延迟回到星云，避免捏合抖动把刚抓到的照片立刻拉走
  const zoomExitTimerRef = useRef<number | null>(null);

  const [soundEnabled, setSoundEnabled] = useState(true);
  const [sceneState, setSceneStateState] = useState<TreeStateValue>(TreeState.TREE);
  const [folderLabel, setFolderLabel] = useState('');
  const [photoCount, setPhotoCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState('');
  const [gestureEnabled, setGestureEnabled] = useState(false);
  const [debug, setDebug] = useState(false);
  const [zoomPhoto, setZoomPhoto] = useState<PhotoSource | null>(null);

  const setSceneState = (next: TreeStateValue) => {
    sceneStateRef.current = next;
    setSceneStateState(next);
    sceneRef.current?.setState(next);
  };

  const clearZoomExitTimer = () => {
    if (zoomExitTimerRef.current !== null) {
      window.clearTimeout(zoomExitTimerRef.current);
      zoomExitTimerRef.current = null;
    }
  };

  // 初始化 3D 场景（原生 Three.js 引擎），组件卸载时释放
  useEffect(() => {
    if (!canvasRef.current) return;
    const handle = createTreeScene(canvasRef.current);
    sceneRef.current = handle;
    return () => {
      handle.dispose();
      sceneRef.current = null;
    };
  }, []);

  // 音效在首次用户点击时才创建 AudioContext（宿主/浏览器的自动播放限制）
  useEffect(() => {
    audioRef.current = createTreeAudio();
    return () => {
      audioRef.current?.dispose();
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    audioRef.current?.setEnabled(soundEnabled);
  }, [soundEnabled]);

  useEffect(() => () => clearZoomExitTimer(), []);

  // 容器尺寸变化（面板展开/收起）时通知渲染器
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => window.dispatchEvent(new Event('resize')));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 手势回调
  const handleGesture = (gesture: TreeStateValue) => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (gesture === TreeState.ZOOM) {
      clearZoomExitTimer();
      // 已经聚焦时不再重复抓取，否则骨骼点抖动会反复切换目标
      if (sceneStateRef.current === TreeState.ZOOM) return;
      if (!hasPhotosRef.current) {
        setToast(t('needPhotosForZoom'));
        return;
      }
      // 捏合抓取：先在 SCATTER 态（照片漂浮），再选最近照片飞到镜头前
      if (sceneStateRef.current === TreeState.TREE) scene.setState(TreeState.SCATTER);
      const photo = scene.zoomToNearestPhoto();
      if (photo) {
        // 照片被“抓住”的瞬间响一声铃：选中反馈与场景切换同步
        audioRef.current?.playSelect();
        sceneStateRef.current = TreeState.ZOOM;
        setSceneStateState(TreeState.ZOOM);
        setZoomPhoto(photo);
      }
      return;
    }
    if (gesture === TreeState.SCATTER && sceneStateRef.current === TreeState.ZOOM) {
      // 松开手指会被识别成「张手」，先给照片 900ms 展示时间；
      // 期间再次捏合会取消 timers，持续张手才回到星云。
      if (zoomExitTimerRef.current === null) {
        zoomExitTimerRef.current = window.setTimeout(() => {
          zoomExitTimerRef.current = null;
          sceneRef.current?.exitZoom();
          setZoomPhoto(null);
          setSceneState(TreeState.SCATTER);
        }, 900);
      }
      return;
    }
    // 握拳聚合：立即退出聚焦
    clearZoomExitTimer();
    if (zoomPhoto) setZoomPhoto(null);
    setSceneState(gesture);
  };
  const handleSwipe = (dx: number, dy: number) => {
    // 只在 SCATTER 态响应挥动惯性（照搬新源）
    if (sceneStateRef.current === TreeState.SCATTER) {
      sceneRef.current?.addHandDelta(dx, dy);
    }
  };

  const gesture = useHandGesture({
    enabled: gestureEnabled,
    debug,
    onGesture: handleGesture,
    onSwipe: handleSwipe,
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
      await sceneRef.current?.setPhotos(result.photos);
      hasPhotosRef.current = true;
      setFolderLabel(result.label);
      setPhotoCount(result.photos.length);
      // 导入后进入散开态，照片漂浮在星云中，可直接捏合抓取放大
      setSceneState(TreeState.SCATTER);
      setToast(`${t('photosFrom')} ${result.label} · ${result.photos.length}${result.skipped ? ` (+${result.skipped})` : ''}`);
    } catch {
      setToast(t('folderError'));
    } finally {
      setLoading(false);
    }
  };

  const exitZoom = () => {
    clearZoomExitTimer();
    sceneRef.current?.exitZoom();
    setZoomPhoto(null);
    setSceneState(TreeState.SCATTER);
  };

  const toggleAssemble = () => {
    if (sceneState === TreeState.ZOOM) {
      exitZoom();
      return;
    }
    setSceneState(sceneState === TreeState.TREE ? TreeState.SCATTER : TreeState.TREE);
  };

  const gestureStatus = sceneState === TreeState.ZOOM
    ? `${t('zooming')}：${zoomPhoto?.name || ''}`
    : gesture.status;

  return (
    <div className="tree-root" onPointerDown={() => audioRef.current?.unlock()}>
      <div ref={canvasRef} className="tree-canvas" />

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
      {gestureStatus && <div className="tree-gesture-status">{gestureStatus}</div>}
      {sceneState === TreeState.ZOOM && (
        <button type="button" className="tree-back-btn" onClick={exitZoom}>{t('backToTree')}</button>
      )}

      <div className="tree-stats">
        <div className="tree-stat">
          <span className="tree-stat-label">{t('memories')}</span>
          <span className="tree-stat-value">{photoCount} <span className="tree-stat-unit">PHOTOS</span></span>
        </div>
        <div className="tree-stat">
          <span className="tree-stat-label">{t('treeState')}</span>
          <span className="tree-stat-value">
            {sceneState === TreeState.TREE ? t('stateTree') : sceneState === TreeState.SCATTER ? t('stateScatter') : t('stateZoom')}
          </span>
        </div>
      </div>

      <div className="tree-toolbar">
        <button type="button" className="tree-btn subtle" onClick={openFolder} disabled={loading}>
          <span aria-hidden="true">📁</span> {t('openFolder')}
        </button>
        <button type="button"
          className={`tree-btn subtle ${soundEnabled ? 'active' : ''}`}
          onClick={() => setSoundEnabled((value) => !value)}
          title={t('soundHint')}>
          <span aria-hidden="true">{soundEnabled ? '🎵' : '🔇'}</span> {soundEnabled ? t('soundOn') : t('soundOff')}
        </button>
        <button type="button" className={`tree-btn subtle ${gestureEnabled ? 'active' : ''}`}
          onClick={() => setGestureEnabled((value) => !value)} title={t('gestureHint')}>
          <span aria-hidden="true">✋</span> {t('gesture')}
        </button>
        {gestureEnabled && (
          <button type="button" className="tree-btn subtle" onClick={() => setDebug((value) => !value)}>
            {debug ? t('hideDebug') : t('debug')}
          </button>
        )}
        <button type="button" className="tree-btn primary" onClick={toggleAssemble}>
          {sceneState === TreeState.TREE ? t('disperse') : t('assemble')}
        </button>
      </div>
    </div>
  );
}
