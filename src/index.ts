/**
 * World 定义：Coo 的装配层按这个挂载，Core 按这个构造实例。
 * 移植参照 `cortico-world-fatfish/src/definition.ts`（同样是 kind:world / api:6）。
 */
import type { WorldDefinition, WorldContext } from 'cortico/world.ts';
import { XINGTUAN_DEFAULTS, XINGTUAN_ID, xingtuanConfigGroups, type XingTuanConfigSection } from './config.ts';
import { XingTuanWorld } from './world.ts';

export const XINGTUAN: WorldDefinition<XingTuanConfigSection> = {
  id: XINGTUAN_ID,
  label: '记忆星团',
  defaults: () => structuredClone(XINGTUAN_DEFAULTS),
  // 没有 preflight：2026-10-30 删掉表情包之后，这个 World 不再依赖任何「外部目录必须配好」的东西。
  // 以前那条检查会在路径解析失败时 throw，把整个世界（连记忆）判成 missing —— 记住这个教训，
  // 以后再加 preflight 也只能在「真的不可能跑」时 throw。
  create: (ctx: WorldContext<XingTuanConfigSection>) =>
    new XingTuanWorld({
      cfg: ctx.cfg,
      secret: (name: string) => ctx.secret(name),
    }),
};

export { xingtuanConfigGroups };
export default XINGTUAN;
