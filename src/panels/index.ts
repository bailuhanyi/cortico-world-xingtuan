import { createMoodHandlers } from './mood.ts';
import { createNavHandlers } from './nav.ts';
import { createReviewHandlers } from './review.ts';
import { createBrainHandlers } from './brain.ts';
import type { BrainPanelContext, MoodPanelContext, NavPanelContext, PanelTable, ReviewPanelContext } from './types.ts';

export interface PanelContext {
  mood: MoodPanelContext;
  nav: NavPanelContext;
  review: ReviewPanelContext;
  brain: BrainPanelContext;
}

export function dispatchPanelInvoke(ctx: PanelContext, panel: string, method: string, args: unknown[]): unknown | Promise<unknown> {
  if (panel === 'nav' || panel === 'review') panel = 'brain';
  const mood = createMoodHandlers(ctx.mood);
  const tables: Record<string, PanelTable> = {
    emotion: mood,
    brain: { ...createNavHandlers(ctx.nav), ...createReviewHandlers(ctx.review), ...createBrainHandlers(ctx.brain), moodDrilldown: mood.moodDrilldown },
  };
  const handler = tables[panel]?.[method];
  if (handler) return handler(args);
  throw new Error(`未知方法：${method}`);
}
