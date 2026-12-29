import fs from 'node:fs';
import path from 'node:path';
import { renderHtml } from '../src/cli/show-html.mjs';

const outDirArg = process.argv[2];
if (!outDirArg || !path.isAbsolute(outDirArg)) {
  console.error('Usage: node scripts/preview-rc-local.mjs <absolute-output-dir>');
  process.exit(1);
}
const OUT_DIR = path.resolve(outDirArg);

const PREVIEW_REPORT = {
  ok: true,
  project: 'Orbit Studio（示例项目）',
  package_version: '0.4.2',
  counts: {
    active: 5,
    archived: 0,
    superseded: 0,
    updated: 3,
    decisions: 2,
  },
  cards: [
    {
      key: 'current',
      title: '当前焦点：导出面板与时间轴收口交接',
      category: 'focus',
      domain: 'global',
      summary: '本周主线为 Orbit Studio 导出队列稳定性收口与快捷键冲突排查；交接前请先核对渲染管线边界决策和缺失的旧版回退配置引用，不要直接删除未确认的记忆卡片。',
      version: 2,
      promoted_version: null,
      updated_at: '2026-12-29T02:00:00.000Z',
    },
    {
      key: 'render-pipeline-boundary',
      title: '渲染管线与导出 Worker 边界收敛',
      category: 'decision',
      domain: 'rendering',
      summary: '主线程仅负责时间轴状态编排与帧预览调度，离屏合成统一通过结构化消息交给导出 Worker 处理；本地已补充取消任务时的资源释放顺序，尚未同步到公开层。',
      version: 3,
      promoted_version: 1,
      updated_at: '2026-12-28T14:30:00.000Z',
    },
    {
      key: 'asset-manifest-contract',
      title: 'Long Asset Fallback Loader Contract / 长路径资源回退加载契约',
      category: 'concept',
      domain: 'pipeline',
      summary: '资源清单需保留兼容别名以便回溯旧工程文件，原记录引用的 packages/orbit-renderer/src/scene/compositor/legacy-fallback-pipeline-configuration-loader.mjs 在当前快照中已缺失，接手后请先与实际源码目录核对是否已完成重命名。',
      version: 2,
      promoted_version: null,
      updated_at: '2026-12-27T09:15:00.000Z',
    },
    {
      key: 'timeline-snap-precision',
      title: '时间轴磁吸阈值与窄屏滚动体验记录',
      category: 'note',
      domain: 'ui',
      summary: '缩放比例低于 25% 时将磁吸阈值从 8px 调整为 4px，避免片段对齐抖动；高 DPI 屏幕下需保持整数像素对齐以减少子像素模糊。',
      version: 1,
      promoted_version: null,
      updated_at: '2026-12-25T16:45:00.000Z',
    },
    {
      key: 'workspace-handoff-checklist',
      title: '开发交接默认检查清单',
      category: 'decision',
      domain: 'workflow',
      summary: '接手任务时优先读取只读快照，按领域查看相关卡片并回到源码与定向测试验证行为；所有记忆变更需先经用户确认并执行版本校验，严禁越界修改无关文件。',
      version: 1,
      promoted_version: 1,
      updated_at: '2026-12-23T11:20:00.000Z',
    },
  ],
  hints: [
    {
      kind: 'promotion_gap',
      key: 'render-pipeline-boundary',
      recorded: '1',
      current: '3',
    },
    {
      kind: 'missing_file',
      key: 'asset-manifest-contract',
      recorded: 'packages/orbit-renderer/src/scene/compositor/legacy-fallback-pipeline-configuration-loader.mjs',
      current: 'missing',
    },
  ],
};

const EMPTY_REPORT = {
  ok: true,
  project: 'Orbit Studio（示例项目）',
  package_version: '0.4.2',
  counts: {
    active: 0,
    archived: 0,
    superseded: 0,
    updated: 0,
    decisions: 0,
  },
  cards: [],
  hints: [],
};

fs.mkdirSync(OUT_DIR, { recursive: true });

const previewPath = path.join(OUT_DIR, 'preview.html');
const emptyPath = path.join(OUT_DIR, 'empty.html');

fs.writeFileSync(previewPath, renderHtml(PREVIEW_REPORT), 'utf8');
fs.writeFileSync(emptyPath, renderHtml(EMPTY_REPORT), 'utf8');

console.log(`Generated ${previewPath}`);
console.log(`Generated ${emptyPath}`);
