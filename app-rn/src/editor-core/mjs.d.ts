/**
 * mjs.d.ts — 仓库根的完整模式内核是 `.mjs`（唯一模型真源），App 只做适配。
 * TS 对 `.mjs` 的解析走通配声明；真实类型由 `src/editor-core/index.ts` 手写 facade 提供。
 */
declare module '*.mjs';
