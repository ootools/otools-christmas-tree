/**
 * 本地合成音效：圣诞铃音背景 + 照片选中音。
 *
 * 全部由 Web Audio 振荡器现场合成，不下载音频文件、不占插件包体积，离线可用。
 * 浏览器/宿主都要求先有用户交互才能出声，因此 AudioContext 在首次点击时创建；
 * 未开启音效或用户交互前，所有方法都是安全的空操作。
 */

export interface TreeAudio {
  /** 用户首次点击时调用，解锁 AudioContext 并开始播放背景铃音 */
  unlock: () => void;
  /** 静音开关（背景音与照片选中音一起控制） */
  setEnabled: (enabled: boolean) => void;
  /** 选中/放大一张照片时的清脆铃音 */
  playSelect: () => void;
  dispose: () => void;
}

interface MelodyNote {
  beat: number;
  midi: number;
  /** 以拍为单位 */
  length: number;
}

const BEAT_SECONDS = 0.3;
const LOOKAHEAD_SECONDS = 0.3;
const SCHEDULER_MS = 60;
const MASTER_VOLUME = 0.32;
const JINGLE_VOLUME = 0.075;

/** 《Jingle Bells》副歌片段，末尾两拍留白（midi = 0 为休止）。公共领域旋律。 */
const MELODY: MelodyNote[] = [
  { beat: 0, midi: 76, length: 1 }, { beat: 1, midi: 76, length: 1 }, { beat: 2, midi: 76, length: 2 },
  { beat: 4, midi: 76, length: 1 }, { beat: 5, midi: 76, length: 1 }, { beat: 6, midi: 76, length: 2 },
  { beat: 8, midi: 76, length: 1 }, { beat: 9, midi: 79, length: 1 },
  { beat: 10, midi: 72, length: 1 }, { beat: 11, midi: 74, length: 1 }, { beat: 12, midi: 76, length: 4 },
  { beat: 16, midi: 77, length: 1 }, { beat: 17, midi: 77, length: 1 }, { beat: 18, midi: 77, length: 1 },
  { beat: 19, midi: 77, length: 0.5 }, { beat: 19.5, midi: 77, length: 0.5 },
  { beat: 20, midi: 77, length: 1 }, { beat: 21, midi: 77, length: 1 }, { beat: 22, midi: 77, length: 1 },
  { beat: 23, midi: 76, length: 1 }, { beat: 24, midi: 76, length: 1 }, { beat: 25, midi: 76, length: 1 },
  { beat: 26, midi: 76, length: 0.5 }, { beat: 26.5, midi: 76, length: 0.5 },
  { beat: 27, midi: 76, length: 1 }, { beat: 28, midi: 74, length: 1 }, { beat: 29, midi: 74, length: 1 },
  { beat: 30, midi: 76, length: 1 }, { beat: 31, midi: 74, length: 1 }, { beat: 32, midi: 79, length: 3 },
  { beat: 35, midi: 0, length: 3 },
];

function midiToFrequency(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function createTreeAudio(): TreeAudio {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let jingleBus: GainNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let timer = 0;
  let noteIndex = 0;
  let nextNoteTime = 0;
  let enabled = true;
  let disposed = false;

  function makeNoiseBuffer(): AudioBuffer | null {
    if (!ctx) return null;
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.12), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  /** 钟铃音色：基频 + 略微失谐的二倍频，指数衰减 */
  function bell(when: number, frequency: number, duration: number, volume: number, bus: GainNode): void {
    if (!ctx) return;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0.0001, when);
    envelope.gain.exponentialRampToValueAtTime(Math.max(volume, 0.0002), when + 0.012);
    envelope.gain.exponentialRampToValueAtTime(0.0001, when + duration);
    envelope.connect(bus);

    const overtone = ctx.createOscillator();
    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(frequency * 2.01, when);
    const overtoneGain = ctx.createGain();
    overtoneGain.gain.value = 0.28;
    overtone.connect(overtoneGain).connect(envelope);

    const fundamental = ctx.createOscillator();
    fundamental.type = 'sine';
    fundamental.frequency.setValueAtTime(frequency, when);
    fundamental.connect(envelope);

    fundamental.start(when);
    overtone.start(when);
    fundamental.stop(when + duration + 0.03);
    overtone.stop(when + duration + 0.03);
  }

  /** 极轻的雪铃噪声，跟着旋律每拍响一下 */
  function sleighBell(when: number): void {
    if (!ctx || !noiseBuffer || !jingleBus) return;
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 5200;
    filter.Q.value = 1.1;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0.0001, when);
    envelope.gain.exponentialRampToValueAtTime(0.13, when + 0.004);
    envelope.gain.exponentialRampToValueAtTime(0.0001, when + 0.09);
    source.connect(filter).connect(envelope).connect(jingleBus);
    source.start(when);
    source.stop(when + 0.12);
  }

  function schedule(): void {
    if (!ctx || !jingleBus || !enabled || disposed) return;
    while (nextNoteTime < ctx.currentTime + LOOKAHEAD_SECONDS) {
      const note = MELODY[noteIndex];
      const length = note.length * BEAT_SECONDS;
      if (note.midi > 0) {
        bell(nextNoteTime, midiToFrequency(note.midi), length * 0.95, JINGLE_VOLUME, jingleBus);
        sleighBell(nextNoteTime);
      }
      nextNoteTime += length;
      noteIndex = (noteIndex + 1) % MELODY.length;
    }
  }

  function startScheduler(): void {
    if (!ctx || timer || !enabled || disposed) return;
    noteIndex = 0;
    nextNoteTime = ctx.currentTime + 0.08;
    schedule();
    timer = window.setInterval(schedule, SCHEDULER_MS);
  }

  function stopScheduler(): void {
    if (timer) window.clearInterval(timer);
    timer = 0;
  }

  return {
    unlock(): void {
      if (disposed || ctx) {
        void ctx?.resume();
        return;
      }
      const Ctor = window.AudioContext || (window as any).webkitAudioContext;
      if (!Ctor) return;
      try {
        ctx = new Ctor();
        master = ctx.createGain();
        master.gain.value = enabled ? MASTER_VOLUME : 0;
        master.connect(ctx.destination);
        jingleBus = ctx.createGain();
        jingleBus.gain.value = 1;
        jingleBus.connect(master);
        noiseBuffer = makeNoiseBuffer();
        void ctx.resume().then(startScheduler).catch(() => undefined);
      } catch {
        ctx = null;
        master = null;
        jingleBus = null;
      }
    },

    setEnabled(next: boolean): void {
      enabled = next;
      if (!ctx || !master) return;
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(next ? MASTER_VOLUME : 0, now + 0.04);
      if (next) startScheduler();
      else stopScheduler();
    },

    playSelect(): void {
      if (!ctx || !master || !enabled || disposed) return;
      const now = ctx.currentTime + 0.005;
      // 上行三音 + 一点高频闪光，听感像“选中并钉住”一张照片
      [84, 88, 91].forEach((midi, idx) => {
        bell(now + idx * 0.075, midiToFrequency(midi), 0.34, 0.28, master!);
      });
      bell(now + 0.16, midiToFrequency(96), 0.5, 0.12, master);
    },

    dispose(): void {
      disposed = true;
      stopScheduler();
      if (ctx) void ctx.close().catch(() => undefined);
      ctx = null;
      master = null;
      jingleBus = null;
      noiseBuffer = null;
    },
  };
}
