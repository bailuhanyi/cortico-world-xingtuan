import { setEmotionIgnored } from '../memory/emotion.ts';
import type { MoodPanelContext, PanelTable } from './types.ts';

export function createMoodHandlers(ctx: MoodPanelContext): PanelTable {
  return {
    mood: () => ctx.readMoodPanel(),
    moodReset: (args) => {
      const reset = (args[0] as { reset?: unknown } | null)?.reset;
      ctx.setMoodCalmSince(reset === false ? 0 : Date.now());
      ctx.clearMoodCache();
      return { ok: true, calmSince: ctx.getMoodCalmSince() };
    },
    moodIgnore: (args) => {
      const request = args[0] as { key?: unknown; ignored?: unknown } | null;
      if (!request || typeof request.key !== 'string' || !request.key
        || (request.ignored !== undefined && typeof request.ignored !== 'boolean')) {
        throw new Error('请提供情绪记录 key 和布尔值 ignored');
      }
      const ignored = request.ignored ?? true;
      if (!setEmotionIgnored(ctx.emotionsPath(), request.key, ignored)) throw new Error('没有找到这条情绪记录');
      ctx.clearMoodCache();
      return { ok: true, key: request.key, ignored };
    },
    moodDrilldown: (args) => ctx.readMoodDrilldown(args[0]),
  };
}
