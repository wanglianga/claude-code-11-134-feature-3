/** 题目规范样例工程：媒体长 5000ms，A=[0,1000)、B=[2000,3000)。 */
import type { ProjectDoc, WordSegment, WordTiming } from './types';
import { DEFAULT_SETTINGS } from './types';

export const SAMPLE_MEDIA_DURATION_MS = 5000;
export const SAMPLE_BLOB_KEY = 'media:sample-pattern-5000';

export function createSampleDoc(): ProjectDoc {
  const now = Date.now();
  return {
    id: 'project-sample-ab-5000',
    name: '规范示例 · A/B 拖动 5000ms',
    media: {
      name: '代码生成时间标记画面-5000ms.webm',
      durationMs: SAMPLE_MEDIA_DURATION_MS,
      kind: 'sample',
      blobKey: SAMPLE_BLOB_KEY,
      mime: 'video/webm',
      width: 1280,
      height: 720,
    },
    settings: { ...DEFAULT_SETTINGS, box: { ...DEFAULT_SETTINGS.box } },
    cues: [
      {
        id: 'cue-A',
        startMs: 0,
        endMs: 1000,
        text: 'A 句：从零毫秒开始',
        source: { kind: 'original' },
      },
      {
        id: 'cue-B',
        startMs: 2000,
        endMs: 3000,
        text: 'B 句：两秒位置的标记',
        source: { kind: 'original' },
      },
    ],
    revision: 1,
    updatedAt: now,
  };
}

/** 空白工程（导入视频后使用）。 */
export function createEmptyDoc(name = '未命名工程'): ProjectDoc {
  return {
    id: `project-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    name,
    media: null,
    settings: { ...DEFAULT_SETTINGS, box: { ...DEFAULT_SETTINGS.box } },
    cues: [],
    revision: 1,
    updatedAt: Date.now(),
  };
}

/**
 * 逐词计时（卡拉OK）规范示例：
 * 整句 [0,2000)，原文 'A B'：
 *   词 A   [0,500)
 *   空白段 [500,800)（静默空档，带独立身份、永不高亮）
 *   词 B   [800,1600)
 * 句尾 [1600,2000) 也是静默。t=500/700 无高亮，t=800 亮 B。
 * 不做任何按字符长度的平均分配，所有区间均为人工给定的固定值。
 */
export const KARAOKE_CUE_ID = 'cue-K';
export function createKaraokeSampleDoc(): ProjectDoc {
  const now = Date.now();
  const wordA: WordSegment = {
    id: 'wseg-k-a',
    kind: 'word',
    text: 'A',
    graphemeStart: 0,
    graphemeEnd: 1,
    startMs: 0,
    endMs: 500,
    timed: true,
  };
  const gap: WordSegment = {
    id: 'wseg-k-gap',
    kind: 'space',
    text: ' ',
    graphemeStart: 1,
    graphemeEnd: 2,
    startMs: 500,
    endMs: 800,
    timed: true,
  };
  const wordB: WordSegment = {
    id: 'wseg-k-b',
    kind: 'word',
    text: 'B',
    graphemeStart: 2,
    graphemeEnd: 3,
    startMs: 800,
    endMs: 1600,
    timed: true,
  };
  const timing: WordTiming = {
    cueId: KARAOKE_CUE_ID,
    segments: [wordA, gap, wordB],
    status: 'resolved',
  };
  return {
    id: 'project-karaoke-2000',
    name: '逐词计时示例 · A/静默/B 2000ms',
    media: {
      name: '代码生成时间标记画面-5000ms.webm',
      durationMs: SAMPLE_MEDIA_DURATION_MS,
      kind: 'sample',
      blobKey: SAMPLE_BLOB_KEY,
      mime: 'video/webm',
      width: 1280,
      height: 720,
    },
    settings: { ...DEFAULT_SETTINGS, box: { ...DEFAULT_SETTINGS.box } },
    cues: [
      {
        id: KARAOKE_CUE_ID,
        startMs: 0,
        endMs: 2000,
        text: 'A B',
        source: { kind: 'original' },
        wordTiming: timing,
      },
    ],
    revision: 1,
    updatedAt: now,
  };
}
