/**
 * useSafeNavigation —— 全局防连点 / 防重复入栈的导航代理（FX-2670）。
 *
 * 站长 2026-12-20：「点作者页有概率进不去，用户就会点五六次，软件卡一会儿，
 * 然后进入五六次那个页面、五六个页面叠加在一起，再点返回整个软件卡死；
 * 所有按键都是这样，第一遍可能卡住了、没有反应。」
 *
 * 根因不是某一个页面：JS 线程在转场/挂载/网络繁忙时会短暂阻塞，用户重复点按后
 * 每个 `onPress` 都会执行一次导航 —— `navigate` 同名路由虽会被 StackRouter 复用，
 * 但 `push`（作者页点表盘）会真的一层层入栈；快速连点不同目标也会堆出多层页面。
 *
 * 这里把全 App 的 `useNavigation` 统一换成同一份带闸门的代理（每个导航器实例独立记账，
 * 不跨页面/测试串味）：
 *   ① 同一个「目标 + 参数」在 900ms 内只放行一次（连点 5-6 次只进 1 页）；
 *   ② 当前栈顶已经是同一路由 + 同一参数时，navigate / push / replace 一律不再入栈；
 *   ③ push 额外加 700ms 节流，防止快速点不同卡片把同一类页面叠起来；
 *   ④ goBack 350ms 内只放行一次，防返回键/返回按钮连点一次退两层。
 * 不改任何页面的业务参数与现有 `useNavigation` 调用写法（别名导出）。
 */
import {useMemo} from 'react';
import {useNavigation} from '@react-navigation/native';

const SAME_TARGET_MS = 900;
const PUSH_GAP_MS = 700;
const BACK_GAP_MS = 350;

type GuardState = {
  lastTarget: string;
  lastTargetAt: number;
  lastPushAt: number;
  lastBackAt: number;
};

let states = new WeakMap<object, GuardState>();
const FALLBACK_STATE: GuardState = {lastTarget: '', lastTargetAt: 0, lastPushAt: 0, lastBackAt: 0};
/* 跨导航对象也要成立的全局节流：转场时 navigation 对象可能随 state 刷新，单靠 WeakMap 会漏。 */
let globalLastPushAt = 0;
let globalLastBackAt = 0;

function stateOf(nav: any): GuardState {
  if (!nav || (typeof nav !== 'object' && typeof nav !== 'function')) return FALLBACK_STATE;
  let state = states.get(nav);
  if (!state) {
    state = {lastTarget: '', lastTargetAt: 0, lastPushAt: 0, lastBackAt: 0};
    states.set(nav, state);
  }
  return state;
}

function stableKey(name: string, params?: unknown): string {
  try {
    return `${name}|${JSON.stringify(params ?? null)}`;
  } catch {
    return `${name}|?`;
  }
}

function sameParams(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  } catch {
    return false;
  }
}

function topRouteOf(nav: any): {name?: string; params?: unknown} | null {
  try {
    let state = typeof nav?.getState === 'function' ? nav.getState() : null;
    let guard = 0;
    while (state && Array.isArray(state.routes) && state.routes.length && guard < 8) {
      guard += 1;
      const route = state.routes[typeof state.index === 'number' ? state.index : state.routes.length - 1];
      if (!route) return null;
      if (route.state && Array.isArray(route.state.routes)) {
        state = route.state;
        continue;
      }
      return route;
    }
  } catch {
    /* getState 不可用（测试 mock / 导航未就绪）时不拦 */
  }
  return null;
}

export function useSafeNavigation<T = any>(): T {
  const nav = useNavigation<any>();
  return useMemo(() => {
    const guarded = Object.create(nav);
    const guard = stateOf(nav);

    const navigateLike = (method: 'navigate' | 'push' | 'replace') =>
      (name: string, params?: any, ...rest: any[]) => {
        const now = Date.now();
        const key = stableKey(name, params);
        const top = topRouteOf(nav);
        if (top && top.name === name && sameParams(top.params, params)) {
          guard.lastTarget = key;
          guard.lastTargetAt = now;
          return;
        }
        if (key === guard.lastTarget && now - guard.lastTargetAt < SAME_TARGET_MS) return;
        if (method === 'push' && (now - guard.lastPushAt < PUSH_GAP_MS || now - globalLastPushAt < PUSH_GAP_MS)) return;
        guard.lastTarget = key;
        guard.lastTargetAt = now;
        if (method === 'push') {
          guard.lastPushAt = now;
          globalLastPushAt = now;
        }
        return typeof nav?.[method] === 'function' ? nav[method](name, params, ...rest) : undefined;
      };

    guarded.navigate = navigateLike('navigate');
    guarded.push = navigateLike('push');
    guarded.replace = navigateLike('replace');
    guarded.goBack = () => {
      const now = Date.now();
      if (now - guard.lastBackAt < BACK_GAP_MS || now - globalLastBackAt < BACK_GAP_MS) return;
      guard.lastBackAt = now;
      globalLastBackAt = now;
      /* 返回上一层后清掉同目标/push 冷却：用户回到列表马上再点同一项应立刻响应。 */
      guard.lastTarget = '';
      guard.lastPushAt = 0;
      globalLastPushAt = 0;
      if (typeof nav?.goBack === 'function') return nav.goBack();
    };
    /* 其余导航方法原样委托（绑定到原 nav，避免 Object.create 改变 this）。 */
    for (const key of ['dispatch', 'addListener', 'removeListener', 'getState', 'getParent', 'canGoBack', 'isFocused', 'emit', 'setParams', 'setOptions', 'reset', 'pop', 'popToTop', 'popTo']) {
      if (typeof nav?.[key] === 'function') guarded[key] = nav[key].bind(nav);
    }
    return guarded as T;
  }, [nav]);
}

/** 仅供回归测试重置模块级节流状态。 */
export function __resetSafeNavigationForTests(): void {
  states = new WeakMap<object, GuardState>();
  FALLBACK_STATE.lastTarget = '';
  FALLBACK_STATE.lastTargetAt = 0;
  FALLBACK_STATE.lastPushAt = 0;
  FALLBACK_STATE.lastBackAt = 0;
  globalLastPushAt = 0;
  globalLastBackAt = 0;
}
