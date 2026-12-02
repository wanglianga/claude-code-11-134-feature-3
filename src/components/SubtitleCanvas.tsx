import { useEffect, useRef } from 'react';
import type { CueLayout, DisplaySettings, FrameSize, Cue } from '../core/types';
import type { WordSegment } from '../core/types';

/** 卡拉OK命中词的高亮色（暖黄）；静默间隙/空白段保持字幕原色，绝不发亮。 */
export const KARAOKE_HIGHLIGHT_COLOR = '#ffd54a';

interface SubtitleCanvasProps {
  frame: FrameSize;
  settings: DisplaySettings;
  layout: CueLayout | undefined;
  visible: Cue | null;
  /** 当前媒体时刻实际命中的词片（停顿/间隙/未计时词为 null） */
  highlightedSegment: WordSegment | null;
  /** 画布 CSS 盒在舞台中的位置（对齐 object-fit:contain 后的实际视频画面） */
  cssRect: { x: number; y: number; width: number; height: number };
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * 字幕叠加 Canvas： backing store 使用用户给定画幅的逻辑坐标系，
 * CSS 尺寸对齐视频实际渲染矩形；文字与框按实测断行结果绘制，
 * 与导出 JSON 中的 lines/widthPx 同源。
 */
export function SubtitleCanvas({ frame, settings, layout, visible, highlightedSegment, cssRect }: SubtitleCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, frame.width, frame.height);
    if (!visible || !layout || layout.lines.length === 0) return;

    const box = settings.box;
    const lineHeight = layout.lineHeight;
    const blockW = layout.maxLineWidth + box.paddingX * 2;
    const blockH = layout.lines.length * lineHeight + box.paddingY * 2;

    let boxX = (frame.width - blockW) / 2;
    let boxY: number;
    if (box.align === 'top') {
      boxY = box.topRatio * frame.height;
    } else if (box.align === 'middle') {
      boxY = (frame.height - blockH) / 2;
    } else {
      boxY = frame.height - box.bottomRatio * frame.height - blockH;
    }
    boxX = Math.max(0, Math.min(boxX, Math.max(0, frame.width - blockW)));
    boxY = Math.max(0, boxY);

    // 字幕框背景
    ctx.save();
    roundRectPath(ctx, boxX, boxY, blockW, blockH, box.radius);
    ctx.globalAlpha = box.bgOpacity;
    ctx.fillStyle = box.background;
    ctx.fill();
    ctx.restore();

    // 超限红色描边（仅提示，不删字不缩字；发布在导出层被阻止）
    if (layout.overflow) {
      ctx.save();
      roundRectPath(ctx, boxX, boxY, blockW, blockH, box.radius);
      ctx.strokeStyle = '#ff4d4f';
      ctx.lineWidth = Math.max(3, frame.width / 640);
      ctx.stroke();
      ctx.restore();
    }

    // 文字（使用与测量完全相同的 font 字符串）
    ctx.save();
    ctx.font = layout.fontString;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = settings.box.color;
    if (box.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.9)';
      ctx.shadowBlur = Math.max(2, frame.height / 220);
      ctx.shadowOffsetY = Math.max(1, frame.height / 260);
    }
    layout.detailedLines.forEach((line, i) => {
      const y = boxY + box.paddingY + lineHeight * (i + 0.5);
      if (!highlightedSegment) {
        // 无逐词高亮：整行一次性绘制（与测量路径完全一致）
        ctx.textAlign = 'center';
        ctx.fillStyle = settings.box.color;
        ctx.fillText(line.text, frame.width / 2, y);
        return;
      }
      // 卡拉OK：逐字素落位绘制，命中词片覆盖的字素换高亮色；静默间隙不发亮
      ctx.textAlign = 'left';
      let cursorX = frame.width / 2 - line.width / 2;
      for (const glyph of line.glyphs) {
        const inHit =
          glyph.graphemeIndex >= highlightedSegment.graphemeStart &&
          glyph.graphemeIndex < highlightedSegment.graphemeEnd;
        ctx.fillStyle = inHit ? KARAOKE_HIGHLIGHT_COLOR : settings.box.color;
        ctx.fillText(glyph.grapheme, cursorX, y);
        cursorX += glyph.width;
      }
    });
    ctx.restore();
  }, [frame, settings, layout, visible, highlightedSegment]);

  const style: React.CSSProperties =
    cssRect.width > 0 && cssRect.height > 0
      ? { left: cssRect.x, top: cssRect.y, width: cssRect.width, height: cssRect.height }
      : { left: 0, top: 0, width: '100%', height: '100%' };

  return (
    <canvas
      ref={canvasRef}
      className="subtitle-canvas"
      width={frame.width}
      height={frame.height}
      style={style}
      data-testid="subtitle-canvas"
      data-active-segment={highlightedSegment?.id ?? ''}
      aria-hidden="true"
    />
  );
}
